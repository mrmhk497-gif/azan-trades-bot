// Actions for the Live Trading Signal Bot.
//
// Data sources (both public, no key; the UI names the source per pair):
//   - Crypto (BTC/ETH/SOL): Coinbase Exchange public API. Binance's public
//     API is geo-blocked from this runtime (verified during the build).
//   - Forex pairs: Yahoo Finance chart API (e.g. EURUSD=X) — real live
//     interbank-market candles. LIVE pairs only: no OTC pairs or prices
//     anywhere (the user explicitly rejected OTC).
//
// v2 (19 Dec 2026): direction comes from a rule gate filtered by ML in
// decideBinary(), a TAYYAR RAHO pre-alert plus one candle-close
// confirmation, a news calendar with a high-impact blackout, and forex
// plans. Evidence: backtest/RESULTS.md.
//
// Usi din ki doosri integration: binary ab paanch timeframes (1m-30m) par
// hai, forex saaton par (1m-4H), OTC candles backend khud laata hai
// (server/src/otc-feed.ts), aur NO TRADE wali khaali screen khatam hai.
// Naap ne dikhaya tha ke aam weekday par bhi GENERATE 84-89% mauqon par
// NO TRADE deta tha (no-trade-diagnosis/REPORT.md), to bot ab hamesha
// direction deta hai aur darja saath likhta hai — MAZBOOT / THEEK /
// KAMZOR, har darjay ka naapa hua Win% samet. NO TRADE sirf do jagah bacha
// hai: market band, ya data nahi aaya. News, rollover aur kharab feed
// rukawat hain, un ka apna naam hai.
// The v1 analysis below (closed candles only, so nothing repaints) is kept
// as a display checklist, because the backtest showed its vote does not
// predict the next candle:
//   - EMA 9 / 21 / 50 trend
//   - RSI 14
//   - Supertrend (ATR 10, factor 3)
//   - UT-Bot-style ATR trailing stop (ATR 10, key 1)
//   - Pivot Support / Resistance levels
// Signal = confluence score of those five checks. Backtest replays the exact
// same scoring over the fetched history: a signal wins when the NEXT candle
// closes in the signal direction.

import { z } from "zod";
import { getDb } from "./db";
import { assessMl, BINARY_INTERVALS, TIERS, type BinaryInterval, type MlAssessment, type Tier } from "./ml";
import {
  fetchOtcCandles, otcFeedConfigured, OTC_PAIRS, OTC_TIMEFRAMES,
  type OtcTimeframe,
} from "./otc-feed";
import { otcFadeReading } from "./otc-strategies";
// Plain JS, verified against the Python that built the training data.
import { aggregateCandles } from "../../ml/features.js";

// Netlify port: the Hatch SDK's defineAction is replaced by this tiny local
// helper with the same shape, so the action definitions below stay unchanged.
// The API route (api/actions.ts) validates `request` with zod and calls
// `handler(args)`; handlers get their Drizzle DB via getDb() (Turso).
function defineAction<R extends z.ZodTypeAny, P extends z.ZodTypeAny>(
  def: {
    description?: string;
    request: R;
    response: P;
    handler: (args: z.infer<R>) => Promise<z.infer<P>>;
  },
) {
  return def;
}

import { and, desc, eq, gte } from "drizzle-orm";
import * as schema from "./schema";

// ---------------------------------------------------------------------------
// Types + indicator math (pure functions over oldest-first candle arrays)
// ---------------------------------------------------------------------------

type Candle = { t: number; o: number; h: number; l: number; c: number; v: number };

/**
 * Every timeframe a panel can offer. Binary uses 1m-30m, forex uses all
 * seven, and the candle fetcher below knows how to build each one from what
 * Yahoo and Coinbase actually sell. Nothing downstream should hardcode a
 * timeframe again - that's how forex ended up stuck with two buttons.
 */
const TIMEFRAMES = ["1m", "5m", "10m", "15m", "30m", "1h", "4h"] as const;
type Timeframe = (typeof TIMEFRAMES)[number];
const TIMEFRAME_SEC: Record<Timeframe, number> = {
  "1m": 60, "5m": 300, "10m": 600, "15m": 900, "30m": 1800, "1h": 3600, "4h": 14400,
};

const CRYPTO_SYMBOLS = ["BTC-USD", "ETH-USD", "SOL-USD"] as const;
type CryptoId = (typeof CRYPTO_SYMBOLS)[number];

// Live forex pairs the user asked for (EUR/USD, EUR/JPY, CAD/JPY, GBP/JPY,
// GBP/USD, ...) — real market pairs only, no OTC variants.
const FOREX_SYMBOLS = [
  "XAU/USD",
  "EUR/USD",
  "GBP/USD",
  "EUR/JPY",
  "GBP/JPY",
  "USD/JPY",
  "CAD/JPY",
  "AUD/USD",
  "USD/CAD",
  "NZD/USD",
  "EUR/GBP",
  "USD/CHF",
  "EUR/CHF",
  "AUD/JPY",
  "CHF/JPY",
  // User ki TradingView watchlist se add hue (2026-12-10):
  "GBP/AUD",
  "XAG/USD",
  "DXY",
] as const;
type ForexId = (typeof FOREX_SYMBOLS)[number];

const FOREX_TICKERS: Record<ForexId, string> = {
  // Gold: Yahoo par spot XAUUSD=X maujood nahi (verified 2026-12-10 —
  // "symbol may be delisted"); live gold candles COMEX gold futures GC=F
  // se aati hain, UI source mein ye saaf likha jata hai.
  "XAU/USD": "GC=F",
  "EUR/USD": "EURUSD=X",
  "GBP/USD": "GBPUSD=X",
  "EUR/JPY": "EURJPY=X",
  "GBP/JPY": "GBPJPY=X",
  "USD/JPY": "USDJPY=X",
  "CAD/JPY": "CADJPY=X",
  "AUD/USD": "AUDUSD=X",
  "USD/CAD": "USDCAD=X",
  "NZD/USD": "NZDUSD=X",
  "EUR/GBP": "EURGBP=X",
  "USD/CHF": "USDCHF=X",
  "EUR/CHF": "EURCHF=X",
  "AUD/JPY": "AUDJPY=X",
  "CHF/JPY": "CHFJPY=X",
  "GBP/AUD": "GBPAUD=X",
  // Silver: Yahoo spot XAGUSD=X delisted hai (verified 2026-12-10, gold ki
  // tarah); live silver candles COMEX silver futures SI=F se aati hain, UI
  // source mein ye saaf likha jata hai.
  "XAG/USD": "SI=F",
  // US Dollar Index.
  DXY: "DX-Y.NYB",
};

const SYMBOLS = [...CRYPTO_SYMBOLS, ...FOREX_SYMBOLS] as const;
type SymbolId = (typeof SYMBOLS)[number];

function isForex(symbol: SymbolId): symbol is ForexId {
  return (FOREX_SYMBOLS as readonly string[]).includes(symbol);
}

/** Display decimals: JPY pairs quote to 3, other forex to 5, crypto as before. */
function priceDecimals(symbol: SymbolId): number {
  if (symbol === "BTC-USD") return 1;
  if (symbol === "ETH-USD") return 2;
  if (symbol === "SOL-USD") return 3;
  if (symbol === "XAU/USD") return 2;
  if (symbol === "XAG/USD" || symbol === "DXY") return 3;
  return symbol.includes("JPY") ? 3 : 5;
}

/** Ek pip ka size: JPY pairs 0.01, baqi forex 0.0001, gold 0.01, silver 0.001. */
function pipSize(symbol: SymbolId): number {
  if (symbol === "BTC-USD") return 1;
  if (symbol === "ETH-USD") return 0.1;
  if (symbol === "SOL-USD") return 0.01;
  if (symbol === "XAU/USD" || symbol === "DXY") return 0.01;
  if (symbol === "XAG/USD") return 0.001;
  return symbol.includes("JPY") ? 0.01 : 0.0001;
}

function emaSeries(values: number[], len: number): (number | null)[] {
  const out: (number | null)[] = new Array(values.length).fill(null);
  if (values.length < len) return out;
  const k = 2 / (len + 1);
  let sum = 0;
  for (let i = 0; i < len; i++) sum += values[i] ?? 0;
  let prev = sum / len;
  out[len - 1] = prev;
  for (let i = len; i < values.length; i++) {
    prev = (values[i] ?? 0) * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

function rsiSeries(closes: number[], len: number): (number | null)[] {
  const out: (number | null)[] = new Array(closes.length).fill(null);
  if (closes.length <= len) return out;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= len; i++) {
    const d = (closes[i] ?? 0) - (closes[i - 1] ?? 0);
    if (d > 0) gain += d;
    else loss -= d;
  }
  let avgGain = gain / len;
  let avgLoss = loss / len;
  out[len] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  for (let i = len + 1; i < closes.length; i++) {
    const d = (closes[i] ?? 0) - (closes[i - 1] ?? 0);
    avgGain = (avgGain * (len - 1) + Math.max(d, 0)) / len;
    avgLoss = (avgLoss * (len - 1) + Math.max(-d, 0)) / len;
    out[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return out;
}

function atrSeries(candles: Candle[], len: number): (number | null)[] {
  const out: (number | null)[] = new Array(candles.length).fill(null);
  if (candles.length <= len) return out;
  const trs: number[] = candles.map((cd, i) => {
    if (i === 0) return cd.h - cd.l;
    const pc = candles[i - 1]?.c ?? cd.c;
    return Math.max(cd.h - cd.l, Math.abs(cd.h - pc), Math.abs(cd.l - pc));
  });
  let sum = 0;
  for (let i = 1; i <= len; i++) sum += trs[i] ?? 0;
  let prev = sum / len;
  out[len] = prev;
  for (let i = len + 1; i < candles.length; i++) {
    prev = (prev * (len - 1) + (trs[i] ?? 0)) / len;
    out[i] = prev;
  }
  return out;
}

/** Supertrend direction per bar: 1 = up (price above line), -1 = down. */
function supertrendDirs(candles: Candle[], atr: (number | null)[], factor: number): (number | null)[] {
  const out: (number | null)[] = new Array(candles.length).fill(null);
  let prevUpper: number | null = null;
  let prevLower: number | null = null;
  let prevDir = 1;
  for (let i = 0; i < candles.length; i++) {
    const cd = candles[i];
    const a = atr[i];
    if (!cd || a == null) continue;
    const mid = (cd.h + cd.l) / 2;
    let upper = mid + factor * a;
    let lower = mid - factor * a;
    const prevClose = i > 0 ? (candles[i - 1]?.c ?? cd.c) : cd.c;
    if (prevUpper != null && prevClose <= prevUpper) upper = Math.min(upper, prevUpper);
    if (prevLower != null && prevClose >= prevLower) lower = Math.max(lower, prevLower);
    let dir = prevDir;
    if (prevUpper != null && cd.c > prevUpper) dir = 1;
    else if (prevLower != null && cd.c < prevLower) dir = -1;
    out[i] = dir;
    prevUpper = upper;
    prevLower = lower;
    prevDir = dir;
  }
  return out;
}

/** UT-Bot-style ATR trailing stop direction per bar: 1 = long side, -1 = short side. */
function utBotDirs(candles: Candle[], atr: (number | null)[], key: number): (number | null)[] {
  const out: (number | null)[] = new Array(candles.length).fill(null);
  let stop = 0;
  for (let i = 0; i < candles.length; i++) {
    const cd = candles[i];
    const a = atr[i];
    if (!cd || a == null) continue;
    const nLoss = key * a;
    const prev = candles[i - 1];
    const prevStop = stop;
    if (i === 0 || prevStop === 0) {
      stop = cd.c - nLoss;
    } else if (prev && cd.c > prevStop && prev.c > prevStop) {
      stop = Math.max(prevStop, cd.c - nLoss);
    } else if (prev && cd.c < prevStop && prev.c < prevStop) {
      stop = Math.min(prevStop, cd.c + nLoss);
    } else if (cd.c > prevStop) {
      stop = cd.c - nLoss;
    } else {
      stop = cd.c + nLoss;
    }
    out[i] = cd.c > stop ? 1 : cd.c < stop ? -1 : (out[i - 1] ?? null);
  }
  return out;
}

function macdSeries(closes: number[]): { macd: (number | null)[]; signal: (number | null)[] } {
  const fast = emaSeries(closes, 12);
  const slow = emaSeries(closes, 26);
  const macd: (number | null)[] = closes.map((_, i) => {
    const f = fast[i];
    const s = slow[i];
    return f != null && s != null ? f - s : null;
  });
  const signal: (number | null)[] = new Array(closes.length).fill(null);
  const start = macd.findIndex((v) => v != null);
  if (start >= 0) {
    const tail = macd.slice(start).map((v) => v ?? 0);
    const sigTail = emaSeries(tail, 9);
    sigTail.forEach((v, k) => {
      signal[start + k] = v;
    });
  }
  return { macd, signal };
}

function bollingerSeries(
  closes: number[],
  len: number,
  mult: number,
): { upper: (number | null)[]; lower: (number | null)[] } {
  const upper: (number | null)[] = new Array(closes.length).fill(null);
  const lower: (number | null)[] = new Array(closes.length).fill(null);
  for (let i = len - 1; i < closes.length; i++) {
    let sum = 0;
    for (let j = i - len + 1; j <= i; j++) sum += closes[j] ?? 0;
    const mean = sum / len;
    let sq = 0;
    for (let j = i - len + 1; j <= i; j++) sq += ((closes[j] ?? 0) - mean) ** 2;
    const sd = Math.sqrt(sq / len);
    upper[i] = mean + mult * sd;
    lower[i] = mean - mult * sd;
  }
  return { upper, lower };
}

type Indicators = {
  emaFast: (number | null)[];
  emaSlow: (number | null)[];
  emaTrend: (number | null)[];
  ema5: (number | null)[];
  ema13: (number | null)[];
  rsi: (number | null)[];
  rsi7: (number | null)[];
  stochK: (number | null)[];
  stochD: (number | null)[];
  stDir: (number | null)[];
  utDir: (number | null)[];
  atr: (number | null)[];
  macd: (number | null)[];
  macdSignal: (number | null)[];
  bbUpper: (number | null)[];
  bbLower: (number | null)[];
};

/** Stochastic %K (length, smoothK) aur %D (smoothD) — chart settings 14,3,3. */
function stochasticSeries(
  candles: Candle[],
  len: number,
  smoothK: number,
  smoothD: number,
): { k: (number | null)[]; d: (number | null)[] } {
  const raw: (number | null)[] = new Array(candles.length).fill(null);
  for (let i = len - 1; i < candles.length; i++) {
    let hh = -Infinity;
    let ll = Infinity;
    for (let j = i - len + 1; j <= i; j++) {
      const cd = candles[j];
      if (!cd) continue;
      if (cd.h > hh) hh = cd.h;
      if (cd.l < ll) ll = cd.l;
    }
    const cd = candles[i];
    if (cd) raw[i] = hh === ll ? 50 : ((cd.c - ll) / (hh - ll)) * 100;
  }
  const sma = (src: (number | null)[], n: number): (number | null)[] => {
    const out: (number | null)[] = new Array(src.length).fill(null);
    for (let i = n - 1; i < src.length; i++) {
      let sum = 0;
      let ok = true;
      for (let j = i - n + 1; j <= i; j++) {
        const v = src[j];
        if (v == null) { ok = false; break; }
        sum += v;
      }
      if (ok) out[i] = sum / n;
    }
    return out;
  };
  const k = sma(raw, smoothK);
  const d = sma(k, smoothD);
  return { k, d };
}

function computeIndicators(candles: Candle[]): Indicators {
  const closes = candles.map((c) => c.c);
  const atr10 = atrSeries(candles, 10);
  const { macd, signal } = macdSeries(closes);
  const bb = bollingerSeries(closes, 20, 2);
  const stoch = stochasticSeries(candles, 14, 3, 3);
  return {
    emaFast: emaSeries(closes, 9),
    emaSlow: emaSeries(closes, 21),
    emaTrend: emaSeries(closes, 50),
    ema5: emaSeries(closes, 5),
    ema13: emaSeries(closes, 13),
    rsi: rsiSeries(closes, 14),
    rsi7: rsiSeries(closes, 7),
    stochK: stoch.k,
    stochD: stoch.d,
    stDir: supertrendDirs(candles, atr10, 3),
    utDir: utBotDirs(candles, atr10, 1),
    atr: atr10,
    macd,
    macdSignal: signal,
    bbUpper: bb.upper,
    bbLower: bb.lower,
  };
}

type Verdict = {
  direction: "BUY" | "SELL" | "WAIT";
  score: number; // signed confluence, -5..+5 — yehi signal ki asal taqat hai
  checks: { label: string; state: "buy" | "sell" | "neutral" }[];
};
// NOTE: koi computed "confidence %" nahi hai. Bot sirf do asal number dikhata
// hai: confluence taqat (score /5) aur pichli candles ka asli backtest Win %.

/** Confluence verdict at bar i. Requires every indicator present at i. */
function verdictAt(candles: Candle[], ind: Indicators, i: number): Verdict | null {
  const cd = candles[i];
  const ef = ind.emaFast[i];
  const es = ind.emaSlow[i];
  const et = ind.emaTrend[i];
  const r = ind.rsi[i];
  const st = ind.stDir[i];
  const ut = ind.utDir[i];
  if (!cd || ef == null || es == null || et == null || r == null || st == null || ut == null) {
    return null;
  }
  const checks: Verdict["checks"] = [];
  let score = 0;

  // 1. EMA trend stack
  if (ef > es && cd.c > et) {
    checks.push({ label: "Trend (EMA 9/21/50): UPAR", state: "buy" });
    score += 1;
  } else if (ef < es && cd.c < et) {
    checks.push({ label: "Trend (EMA 9/21/50): NEECHE", state: "sell" });
    score -= 1;
  } else {
    checks.push({ label: "Trend (EMA 9/21/50): SIDEWAYS", state: "neutral" });
  }

  // 2. RSI zone
  if (r >= 70) {
    checks.push({ label: `RSI ${r.toFixed(0)}: OVERBOUGHT — BUY risky`, state: "sell" });
    score -= 1;
  } else if (r <= 30) {
    checks.push({ label: `RSI ${r.toFixed(0)}: OVERSOLD — SELL risky`, state: "buy" });
    score += 1;
  } else if (r > 50) {
    checks.push({ label: `RSI ${r.toFixed(0)}: buyers strong`, state: "buy" });
    score += 1;
  } else if (r < 50) {
    checks.push({ label: `RSI ${r.toFixed(0)}: sellers strong`, state: "sell" });
    score -= 1;
  } else {
    checks.push({ label: `RSI ${r.toFixed(0)}: beech mein`, state: "neutral" });
  }

  // 3. Supertrend
  if (st === 1) {
    checks.push({ label: "Supertrend: UPAR", state: "buy" });
    score += 1;
  } else {
    checks.push({ label: "Supertrend: NEECHE", state: "sell" });
    score -= 1;
  }

  // 4. UT Bot trailing stop
  if (ut === 1) {
    checks.push({ label: "UT Bot: BUY side", state: "buy" });
    score += 1;
  } else if (ut === -1) {
    checks.push({ label: "UT Bot: SELL side", state: "sell" });
    score -= 1;
  } else {
    checks.push({ label: "UT Bot: clear nahi", state: "neutral" });
  }

  // 5. Candle momentum
  if (cd.c > cd.o) {
    checks.push({ label: "Aakhri candle: GREEN (buyers)", state: "buy" });
    score += 1;
  } else if (cd.c < cd.o) {
    checks.push({ label: "Aakhri candle: RED (sellers)", state: "sell" });
    score -= 1;
  } else {
    checks.push({ label: "Aakhri candle: DOJI (koi zor nahi)", state: "neutral" });
  }

  const direction: Verdict["direction"] = score >= 3 ? "BUY" : score <= -3 ? "SELL" : "WAIT";
  return { direction, score, checks };
}

// ---------------------------------------------------------------------------
// Multi-timeframe confluence: bare timeframes (5m/15m/1h) ka trend signal ki
// direction aur taqat tay karne mein shamil hota hai — rokta nahi hai,
// kyunki on-demand signal har click par chahiye.
// ---------------------------------------------------------------------------

type HtfSeries = {
  label: string; // "5m" | "15m" | "1h"
  points: { closeTime: number; dir: -1 | 0 | 1 }[]; // per closed HTF candle
};

function htfDirAt(series: HtfSeries, timeMs: number): -1 | 0 | 1 | null {
  let lo = 0;
  let hi = series.points.length - 1;
  let found: -1 | 0 | 1 | null = null;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const p = series.points[mid];
    if (!p) break;
    if (p.closeTime <= timeMs) {
      found = p.dir;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found;
}

type StrategyHit = { name: string; dir: "BUY" | "SELL" | null };

/**
 * Multi-strategy scanner at bar i (last CLOSED candle). Har strategy alag
 * check hoti hai; koi ek bhi match ho to signal banta hai — sab ke milne ka
 * wait nahi hota. Fixed order, taake checks list hamesha ek jaisi dikhe.
 */
function strategiesAt(candles: Candle[], ind: Indicators, i: number): StrategyHit[] {
  const cd = candles[i];
  const prev = candles[i - 1];
  if (!cd || !prev) return [];
  const hits: StrategyHit[] = [];
  const atr = ind.atr[i] ?? Math.max(cd.h - cd.l, 0);

  // 1. EMA Trend — EMA 9/21 stack + price EMA 50 ke saath
  const ef = ind.emaFast[i];
  const es = ind.emaSlow[i];
  const et = ind.emaTrend[i];
  hits.push({
    name: "EMA Trend",
    dir:
      ef != null && es != null && et != null
        ? ef > es && cd.c > et
          ? "BUY"
          : ef < es && cd.c < et
            ? "SELL"
            : null
        : null,
  });

  // 2. RSI Bounce — oversold se upar palatna / overbought se neeche palatna
  const r = ind.rsi[i];
  const rp = ind.rsi[i - 1];
  hits.push({
    name: "RSI Bounce",
    dir:
      r != null && rp != null
        ? rp <= 35 && r > rp && r <= 55
          ? "BUY"
          : rp >= 65 && r < rp && r >= 45
            ? "SELL"
            : null
        : null,
  });

  // 3. Supertrend Flip — is candle par direction badla
  const st = ind.stDir[i];
  const stp = ind.stDir[i - 1];
  hits.push({
    name: "Supertrend Flip",
    dir: st != null && stp != null && st !== stp ? (st === 1 ? "BUY" : "SELL") : null,
  });

  // 4. Support/Resistance Bounce — level ko touch karke palatna
  const levels = nearestLevels(candles, i, cd.c);
  const tol = atr * 0.3;
  hits.push({
    name: "S/R Bounce",
    dir:
      levels.support != null && cd.l <= levels.support + tol && cd.c > levels.support && cd.c > cd.o
        ? "BUY"
        : levels.resistance != null && cd.h >= levels.resistance - tol && cd.c < levels.resistance && cd.c < cd.o
          ? "SELL"
          : null,
  });

  // 5. Order Block / FVG — zone mein wapas aakar palatna
  let obFvg: "BUY" | "SELL" | null = null;
  for (let j = Math.max(2, i - 12); j <= i && obFvg == null; j++) {
    const cj = candles[j];
    const cj2 = candles[j - 2];
    const cj1 = candles[j - 1];
    if (!cj || !cj2 || !cj1) continue;
    // Bullish FVG: j ki low, j-2 ki high se upar — gap zone [cj2.h, cj.l]
    if (cj.l > cj2.h && cd.l <= cj.l && cd.l >= cj2.h - tol && cd.c > cd.o && j < i) obFvg = "BUY";
    // Bearish FVG: j ki high, j-2 ki low se neeche — gap zone [cj.h, cj2.l]
    if (obFvg == null && cj.h < cj2.l && cd.h >= cj.h && cd.h <= cj2.l + tol && cd.c < cd.o && j < i) obFvg = "SELL";
    // Bullish Order Block: j-1 bearish candle, j par strong bullish displacement
    if (
      obFvg == null &&
      cj1.c < cj1.o &&
      cj.c > cj.o &&
      cj.c - cj.o >= atr &&
      cd.l <= cj1.h &&
      cd.l >= cj1.l - tol &&
      cd.c > cd.o &&
      j < i
    )
      obFvg = "BUY";
    // Bearish Order Block: j-1 bullish candle, j par strong bearish displacement
    if (
      obFvg == null &&
      cj1.c > cj1.o &&
      cj.c < cj.o &&
      cj.o - cj.c >= atr &&
      cd.h >= cj1.l &&
      cd.h <= cj1.h + tol &&
      cd.c < cd.o &&
      j < i
    )
      obFvg = "SELL";
  }
  hits.push({ name: "Order Block / FVG", dir: obFvg });

  // 6. Engulfing Candle — is candle ne pichli ko poora nigal liya
  hits.push({
    name: "Engulfing Candle",
    dir:
      prev.c < prev.o && cd.c > cd.o && cd.c >= prev.o && cd.o <= prev.c
        ? "BUY"
        : prev.c > prev.o && cd.c < cd.o && cd.c <= prev.o && cd.o >= prev.c
          ? "SELL"
          : null,
  });

  // 7. MACD Cross — MACD line ne signal line ko is candle par cross kiya
  const m = ind.macd[i];
  const ms = ind.macdSignal[i];
  const mp = ind.macd[i - 1];
  const msp = ind.macdSignal[i - 1];
  hits.push({
    name: "MACD Cross",
    dir:
      m != null && ms != null && mp != null && msp != null
        ? mp <= msp && m > ms
          ? "BUY"
          : mp >= msp && m < ms
            ? "SELL"
            : null
        : null,
  });

  // 8. Bollinger Bounce — band ko touch karke andar wapas band hona
  const bbU = ind.bbUpper[i];
  const bbL = ind.bbLower[i];
  hits.push({
    name: "Bollinger Bounce",
    dir:
      bbL != null && cd.l <= bbL && cd.c > bbL && cd.c > cd.o
        ? "BUY"
        : bbU != null && cd.h >= bbU && cd.c < bbU && cd.c < cd.o
          ? "SELL"
          : null,
  });

  // 9. Supply / Demand Zone (Buyer / Seller Zone) — demand (buyer) zone ko
  // touch karke bullish band hona = BUY; supply (seller) zone ko touch karke
  // bearish band hona = SELL. Zones sirf confirmed pivots se banti hain.
  const zones = allZones(candles, i);
  let sdDir: "BUY" | "SELL" | null = null;
  for (const z of zones.demand) {
    if (cd.l <= z.top + tol && cd.l >= z.bottom - tol && cd.c > cd.o) {
      sdDir = "BUY";
      break;
    }
  }
  if (sdDir == null) {
    for (const z of zones.supply) {
      if (cd.h >= z.bottom - tol && cd.h <= z.top + tol && cd.c < cd.o) {
        sdDir = "SELL";
        break;
      }
    }
  }
  hits.push({ name: "Supply / Demand Zone", dir: sdDir });

  // --- User ke TradingView chart (OANDA:XAUUSD 5m) ke indicators se li gayi
  // strategies. Chart par ICT aur Early Binary ki identical duplicate copies
  // theen — yahan har logic sirf EK baar gini jati hai. Signal hamesha band
  // (closed) candle par banta hai, chart ka "before candle close" wala
  // option yahan NAHI hai — repaint kabhi nahi hota.

  // 10. Early Binary EMA+RSI (EMA fast 5 / slow 13, RSI 7, CALL 52 / PUT 48,
  // EMA trend filter ON): fast > slow aur RSI(7) > 52 = BUY (CALL);
  // fast < slow aur RSI(7) < 48 = SELL (PUT).
  const e5 = ind.ema5[i];
  const e13 = ind.ema13[i];
  const r7 = ind.rsi7[i];
  hits.push({
    name: "Early Binary EMA+RSI (EMA 5/13, RSI 7, 52/48)",
    dir:
      e5 != null && e13 != null && r7 != null
        ? e5 > e13 && r7 > 52
          ? "BUY"
          : e5 < e13 && r7 < 48
            ? "SELL"
            : null
        : null,
  });

  // 11. Stochastic + RSI Reversal (Stoch 14,3,3, oversold 30 / overbought 70,
  // cooldown 2): oversold zone mein %K %D ko upar cross kare aur RSI upar
  // jaye = BUY; overbought mein neeche cross aur RSI neeche = SELL. Ek hi
  // direction ka cross pichli 2 candles mein ho chuka ho to dobara nahi.
  const stochCross = (j: number): "BUY" | "SELL" | null => {
    const k = ind.stochK[j];
    const d = ind.stochD[j];
    const kp = ind.stochK[j - 1];
    const dp = ind.stochD[j - 1];
    const rj = ind.rsi[j];
    const rjp = ind.rsi[j - 1];
    if (k == null || d == null || kp == null || dp == null || rj == null || rjp == null) return null;
    if (kp <= dp && k > d && kp <= 30 && rj > rjp) return "BUY";
    if (kp >= dp && k < d && kp >= 70 && rj < rjp) return "SELL";
    return null;
  };
  const crossNow = stochCross(i);
  hits.push({
    name: "Stochastic + RSI Reversal (Stoch 14,3,3, cooldown 2)",
    dir:
      crossNow != null && stochCross(i - 1) !== crossNow && stochCross(i - 2) !== crossNow
        ? crossNow
        : null,
  });

  // 12. ICT MSS/BOS (length 5): sab se taza confirmed swing high ko close
  // taaza tode = bullish MSS/BOS (BUY); swing low tode = bearish (SELL).
  // Swing sirf tab usable hai jab us ke 5 right bars band ho chuke hon —
  // lookahead/repaint nahi. Order Block/FVG wali strategy alag rehti hai.
  const swings = pivotPoints(candles, i);
  const lastSwingHigh = swings.highs[swings.highs.length - 1];
  const lastSwingLow = swings.lows[swings.lows.length - 1];
  const mssDir: "BUY" | "SELL" | null =
    lastSwingHigh && prev.c <= lastSwingHigh.price && cd.c > lastSwingHigh.price
      ? "BUY"
      : lastSwingLow && prev.c >= lastSwingLow.price && cd.c < lastSwingLow.price
        ? "SELL"
        : null;
  hits.push({ name: "ICT MSS/BOS (length 5)", dir: mssDir });

  // 13. Liquidity Sweep Reversal (lookback 15): pichli 15 candles ka high
  // sweep karke wapas andar bearish close = SELL; low sweep karke bullish
  // close andar = BUY.
  let sweepDir: "BUY" | "SELL" | null = null;
  if (i >= 15) {
    let priorHigh = -Infinity;
    let priorLow = Infinity;
    for (let j = i - 15; j < i; j++) {
      const cj = candles[j];
      if (!cj) continue;
      if (cj.h > priorHigh) priorHigh = cj.h;
      if (cj.l < priorLow) priorLow = cj.l;
    }
    if (cd.h > priorHigh && cd.c < priorHigh && cd.c < cd.o) sweepDir = "SELL";
    else if (cd.l < priorLow && cd.c > priorLow && cd.c > cd.o) sweepDir = "BUY";
  }
  hits.push({ name: "Liquidity Sweep Reversal (lookback 15)", dir: sweepDir });

  // --- Backtest (XAUUSD 5m, 9 Dec 20:30 – 10 Dec 05:27 UTC, ~100 candles,
  // 8 rejection examples: 7 reversal bane, 1 fail) se li gayi rejection
  // strategies. Sample chhota hai (ek session) — is liye koi fixed Win%
  // claim nahi; bot ka apna backtest (jo in strategies ko bhi replay karta
  // hai) hi asli number dikhata hai. Sab band candles par, no repaint.
  // BUY side (neeche wali rejection FVG/OB par) sab se reliable rahi (3/3);
  // SELL side mixed rahi aur ek level (3,820–3,845) toot gaya tha — is liye
  // Sweep-and-Fail Guard har rejection strategy par laagu hai.

  // Sweep-and-Fail Guard helpers: level pichhli 8 candles mein toot chuka ho
  // (us ke paar close hua ho) to wo rejection nahi, breakout hai — us level
  // par reversal signal nahi diya jata.
  let guardBlocked = false;
  const brokenBelow = (level: number): boolean => {
    for (let j = Math.max(0, i - 8); j < i - 1; j++) {
      const cj = candles[j];
      if (cj && cj.c < level - tol) return true;
    }
    return false;
  };
  const brokenAbove = (level: number): boolean => {
    for (let j = Math.max(0, i - 8); j < i - 1; j++) {
      const cj = candles[j];
      if (cj && cj.c > level + tol) return true;
    }
    return false;
  };

  // 14. Rejection Wick + Reversal: pichhli candle ki wick range ka 60% ya us
  // se zyada ho (ya body se 2x bari) AUR kisi level par ho (S/R, POC proxy),
  // phir ye band candle opposite direction mein confirm kare. Lower wick at
  // support = BUY, upper wick at resistance = SELL. Guard laagu hai.
  const pocLevel = pocProxy(candles, i + 1);
  const levelCandidates = [
    ...levels.supports,
    ...levels.resistances,
    ...(pocLevel != null ? [pocLevel] : []),
  ];
  const prevRange = prev.h - prev.l;
  const prevBody = Math.abs(prev.c - prev.o);
  const lowerWick = Math.min(prev.o, prev.c) - prev.l;
  const upperWick = prev.h - Math.max(prev.o, prev.c);
  const bigLowerWick =
    prevRange > 0 && (lowerWick >= 0.6 * prevRange || (prevBody > 0 && lowerWick >= 2 * prevBody));
  const bigUpperWick =
    prevRange > 0 && (upperWick >= 0.6 * prevRange || (prevBody > 0 && upperWick >= 2 * prevBody));
  let rejectionDir: "BUY" | "SELL" | null = null;
  if (bigLowerWick && cd.c > cd.o && cd.c > prev.c) {
    for (const level of levelCandidates) {
      const atLevel = prev.l <= level + tol && prev.l >= level - atr && prev.c > level;
      if (!atLevel) continue;
      if (brokenBelow(level)) {
        guardBlocked = true;
        continue;
      }
      rejectionDir = "BUY";
      break;
    }
  }
  if (rejectionDir == null && bigUpperWick && cd.c < cd.o && cd.c < prev.c) {
    for (const level of levelCandidates) {
      const atLevel = prev.h >= level - tol && prev.h <= level + atr && prev.c < level;
      if (!atLevel) continue;
      if (brokenAbove(level)) {
        guardBlocked = true;
        continue;
      }
      rejectionDir = "SELL";
      break;
    }
  }
  hits.push({
    name: "Rejection Wick + Reversal (wick ≥60% range ya body se 2x, level par, agli candle confirm)",
    dir: rejectionDir,
  });

  // 15. FVG/OB Rejection: price FVG ya Order Block zone ke andar dip karke
  // wapas bahar close ho (neeche se upar = BUY, upar se neeche = SELL).
  // Buy-side FVG/OB rejections backtest mein sab se reliable raheen (3/3),
  // is liye BUY side ko extra weight (ek extra count) milta hai. Guard
  // laagu hai: zone pehle toot chuka ho to signal nahi.
  type RejectionZone = { top: number; bottom: number };
  const buyZones: RejectionZone[] = [];
  const sellZones: RejectionZone[] = [];
  for (let j = Math.max(2, i - 12); j < i; j++) {
    const cj = candles[j];
    const cj1 = candles[j - 1];
    const cj2 = candles[j - 2];
    if (!cj || !cj1 || !cj2) continue;
    if (cj.l > cj2.h) buyZones.push({ bottom: cj2.h, top: cj.l }); // bullish FVG
    if (cj.h < cj2.l) sellZones.push({ bottom: cj.h, top: cj2.l }); // bearish FVG
    if (cj1.c < cj1.o && cj.c > cj.o && cj.c - cj.o >= atr)
      buyZones.push({ bottom: cj1.l, top: cj1.h }); // bullish Order Block
    if (cj1.c > cj1.o && cj.c < cj.o && cj.o - cj.c >= atr)
      sellZones.push({ bottom: cj1.l, top: cj1.h }); // bearish Order Block
  }
  let fvgObDir: "BUY" | "SELL" | null = null;
  for (const z of buyZones) {
    if (cd.l <= z.top && cd.l >= z.bottom - atr && cd.c > z.top && cd.c > cd.o) {
      if (brokenBelow(z.bottom)) {
        guardBlocked = true;
        continue;
      }
      fvgObDir = "BUY";
      break;
    }
  }
  if (fvgObDir == null) {
    for (const z of sellZones) {
      if (cd.h >= z.bottom && cd.h <= z.top + atr && cd.c < z.bottom && cd.c < cd.o) {
        if (brokenAbove(z.top)) {
          guardBlocked = true;
          continue;
        }
        fvgObDir = "SELL";
        break;
      }
    }
  }
  hits.push({
    name: "FVG/OB Rejection (zone mein dip karke wapas bahar close)",
    dir: fvgObDir,
  });
  if (fvgObDir === "BUY") {
    hits.push({
      name: "FVG/OB Buy-side Weight (backtest mein sab se reliable — extra count)",
      dir: "BUY",
    });
  }

  // 16. Sweep-and-Fail Guard (status): toota hua level mila to reversal
  // signal roka gaya; ye khud direction nahi deta, sirf guard ki halat
  // checklist mein dikhata hai.
  hits.push({
    name: guardBlocked
      ? "Sweep-and-Fail Guard: level pehle toot chuka tha — reversal signal roka gaya (breakout samjho, rejection nahi)"
      : "Sweep-and-Fail Guard: toota hua level nahi mila — rejection signals allowed hain",
    dir: null,
  });

  // 17. MSS Confirmation: rejection ke saath usi direction ka MSS/BOS ho to
  // signal mazboot gina jata hai (strategy count mein +1).
  const anyRejection = rejectionDir ?? fvgObDir;
  hits.push({
    name: "MSS Confirmation (rejection + usi direction ka MSS/BOS = +1 taqat)",
    dir: anyRejection != null && mssDir === anyRejection ? anyRejection : null,
  });

  return hits;
}

type SignalVerdict = {
  direction: "BUY" | "SELL"; // on-demand: har click par hamesha ek direction
  strength: "kamzor" | "medium" | "mazboot";
  strategies: string[]; // jin strategies se signal bana
  strategyCount: number;
  htfAgree: number;
  htfTotal: number;
  checks: Verdict["checks"];
};

/**
 * On-demand scanner signal at bar i. Direction = jis taraf zyada strategies
 * mili hon; tie ya zero match par confluence lean (EMA/RSI/Supertrend/UT
 * Bot/candle score + bare timeframe trend) direction deta hai, taake har
 * click par signal aaye. Taqat strategies ki tadaad se: 1 = kamzor,
 * 2 = theek (medium), 3 ya zyada = mazboot.
 */
function signalAt(
  candles: Candle[],
  ind: Indicators,
  i: number,
  intervalSec: number,
  htfs: HtfSeries[],
): SignalVerdict | null {
  const cd = candles[i];
  if (!cd) return null;
  const hits = strategiesAt(candles, ind, i);
  const buys = hits.filter((h) => h.dir === "BUY");
  const sells = hits.filter((h) => h.dir === "SELL");

  const sigCloseTime = cd.t + intervalSec * 1000;
  const htfDirs = htfs.map((h) => htfDirAt(h, sigCloseTime));

  let direction: "BUY" | "SELL";
  if (buys.length !== sells.length) {
    direction = buys.length > sells.length ? "BUY" : "SELL";
  } else {
    // Tie / zero match: confluence lean se direction.
    const v = verdictAt(candles, ind, i);
    if (!v) return null;
    let score = v.score;
    if (score === 0) {
      const ef = ind.emaFast[i];
      const es = ind.emaSlow[i];
      score = cd.c > cd.o ? 1 : cd.c < cd.o ? -1 : ef != null && es != null && ef >= es ? 1 : -1;
    }
    const htfSum = htfDirs.reduce<number>((s, d) => s + (d ?? 0), 0);
    const lean = score + htfSum;
    direction = lean > 0 ? "BUY" : lean < 0 ? "SELL" : score > 0 ? "BUY" : "SELL";
  }
  const want: -1 | 1 = direction === "BUY" ? 1 : -1;
  const fired = hits.filter((h) => h.dir === direction);
  const strategyCount = fired.length;
  const strategies =
    strategyCount > 0 ? fired.map((h) => h.name) : ["Confluence Jhukao (koi strategy match nahi hui)"];
  const strength: SignalVerdict["strength"] =
    strategyCount >= 3 ? "mazboot" : strategyCount === 2 ? "medium" : "kamzor";

  const checks: Verdict["checks"] = hits.map((h) => ({
    label: h.name.startsWith("Sweep-and-Fail Guard")
      ? h.name
      : h.dir == null
        ? `${h.name}: koi match nahi`
        : `${h.name}: ${h.dir}${h.dir === direction ? " ✓ signal mein shamil" : " (ulti taraf — count nahi hua)"}`,
    state: h.dir === "BUY" ? "buy" : h.dir === "SELL" ? "sell" : "neutral",
  }));
  let htfAgree = 0;
  htfs.forEach((h, k) => {
    const d = htfDirs[k] ?? null;
    const agree = d === want;
    if (agree) htfAgree++;
    const dirWord = d === 1 ? "UPAR" : d === -1 ? "NEECHE" : "SIDEWAYS";
    checks.push({
      label: `${h.label} trend: ${dirWord}${agree ? " — signal se agree" : " — signal se agree nahi"}`,
      state: d === 1 ? "buy" : d === -1 ? "sell" : "neutral",
    });
  });

  return { direction, strength, strategies, strategyCount, htfAgree, htfTotal: htfs.length, checks };
}

// ---------------------------------------------------------------------------
// v2 BINARY DECISION — evidence-based, from the real backtest in backtest/
// (19 Dec 2026; 183,687 1m bars + 355,316 5m bars, realistic judging:
// entry at the next candle OPEN, win = next close beyond that open).
//
// What the data said, plainly:
//   * The v1 engine above (signalAt) scored 49.6% on 1m and 49.3% on 5m,
//     and it got WORSE as more strategies agreed (1 strategy 50.3%, 6+
//     49.0% on 5m). The strategies are mostly trend/state checks, so their
//     agreement just means "price already moved" — ICT MSS/BOS was the
//     worst at 47.2% (5m, n=21,437), Early Binary EMA+RSI 49.0%, EMA Trend
//     49.2%. Reversal checks were the only ones above 50% (RSI Bounce
//     50.7%, Liquidity Sweep 50.2%). The 17 strategies therefore no longer
//     vote on direction; they stay as a display checklist only.
//   * The one setup that beat 50% out-of-sample was fading a candle that
//     has stretched too far, measured three independent ways (below).
//     v2: 1m 53.6% (n=8,318; out-of-sample half 54.1%, n=4,170),
//     5m 52.6% (n=19,323; out-of-sample 52.5%, n=9,589). Forex alone is
//     weaker (1m 52.2%, 5m 51.6%) than crypto (57.4% / 56.4%). At an 85%
//     payout breakeven is 54.1%, so nobody should promise profit from
//     this — the UI must show the real numbers, and no code here invents a
//     confidence percentage.
//   * A hard higher-timeframe filter was tested, not assumed: requiring
//     no HTF against us lifts 5m to 54.9% but keeps only 1,801 of 19,323
//     signals (~1/day/pair), and on 1m it changed nothing (53.7% vs
//     53.6%). HTF agreement therefore sets the strength label instead of
//     vetoing. SIGNAL_RULES.htfHardFilter can flip that in one line if
//     Azan prefers fewer signals after seeing the trade-off table.
// ---------------------------------------------------------------------------

const SIGNAL_RULES = {
  minScore: 3, // >=3 points always means >=2 independent checks agree
  minAtrPct: 10, // dead volatility: mostly ties, no edge
  htfHardFilter: false,
  newsBlackoutBeforeMin: 10,
  newsBlackoutAfterMin: 10,
};

// Pairs whose Yahoo 1m feed is not real 1m data (verified 2026-12-19):
// AUD/USD and NZD/USD publish a value only every 2 minutes, EUR/USD repeats
// the same close for ~49% of minutes (its 61% "win rate" in the raw
// backtest was that artifact, with 46% ties). GBP/USD 1m is close-only, so
// it is excluded from the ML model too (server/src/ml.ts), so 1m GBP/USD
// now returns NO TRADE rather than a warning.
const BAD_1M_PAIRS = ["EUR/USD", "AUD/USD", "NZD/USD"];

// Ye gate + model wali configuration ke numbers hain, rule akela nahi.
// Rule-only figures backtest/RESULTS.md aur ml/REPORT.md mein hain.
//
// Ek farq saaf rakho: screen par jo number member pehle parhta hai wo us
// ke DARJAY ka hai (TIERS, server/src/ml.ts), ye wala nahi. Ye table
// "Aur tafseel" ke backtest hisse ke liye hai — poori configuration kaisi
// chali, crypto aur forex alag alag. Darjon ke naap mein news blackout
// bahar tha, is table ke tests mein wo shamil tha aur scope line ye kehti
// hai, is liye dono ke numbers bilkul ek jaisay nahi milenge. Hadd badlay
// to dono saath badalnay honge, warna screen jhoot bolna shuru kar degi.
const RESEARCH_BACKTEST = {
  "1m": {
    scope: "Walk-forward test 16–18 Dec 2026 (sirf 3 din, 17 pairs) · 1m · exhaustion setup + ML model ki razamandi · Yahoo/Coinbase · entry agli candle ke open par · ties win% se bahar · EUR/USD, GBP/USD aur 21:00 UTC ke baad forex bahar · news blackout is test mein nahi tha, wo alag se lagta hai · 3 din chhota sample hai, is % ko waada na samjho",
    forex: { total: 1462, wins: 746, losses: 662, ties: 54, winPct: 53.0 },
    crypto: { total: 710, wins: 408, losses: 294, ties: 8, winPct: 58.1 },
    overall: { total: 2172, wins: 1154, losses: 956, ties: 62, winPct: 54.7 },
    outOfSampleWinPct: 54.7,
    v1WinPct: 49.6,
  },
  "5m": {
    scope: "Walk-forward test 21 Nov–19 Dec 2026 (28 din, 20 pairs, model ne ye candles pehle nahi dekhi theen) · 5m · setup (exhaustion ya Bollinger+RSI mean-reversion) + ML filter · Yahoo/Coinbase · entry agli candle ke open par · ties win% se bahar · EUR/USD aur 21:00 UTC ke baad forex bahar · news blackout is test mein nahi tha, wo alag se lagta hai",
    forex: { total: 1546, wins: 793, losses: 725, ties: 28, winPct: 52.2 },
    crypto: { total: 1005, wins: 578, losses: 415, ties: 12, winPct: 58.2 },
    overall: { total: 2551, wins: 1371, losses: 1140, ties: 40, winPct: 54.6 },
    outOfSampleWinPct: 54.6,
    v1WinPct: 49.3,
  },
  // 10m/15m/30m: ml/TIMEFRAMES-REPORT.md, gate + direction model ki
  // razamandi (>0.50). Bara timeframe zyada acha nahi nikla — signals kam
  // ho jatay hain aur haftay se haftay ka farq barh jata hai. v1WinPct
  // yahan v1 engine nahi hai (wo in timeframes par naapa hi nahi gaya);
  // 50 ka matlab sirf sikka hai, aur scope line ye kehti hai.
  "10m": {
    scope: "Walk-forward test 7 Nov–19 Dec 2026 (42 din, 6 haftay, 20 pairs, model ne ye candles pehle nahi dekhi theen) · 10m · setup (exhaustion ya Bollinger+RSI mean-reversion) + ML model ki razamandi · Yahoo/Coinbase · entry agli candle ke open par · ties win% se bahar · EUR/USD aur 21:00 UTC ke baad forex bahar, trade honay wali candle samet · news blackout is test mein nahi tha, wo alag se lagta hai · haftay 48.5% se 61.3% tak gaye, is % ko waada na samjho · purana v1 engine is timeframe par naapa nahi gaya, 50% sirf sikka hai",
    forex: { total: 3696, wins: 1920, losses: 1698, ties: 78, winPct: 53.07 },
    crypto: { total: 1126, wins: 661, losses: 458, ties: 7, winPct: 59.07 },
    overall: { total: 4822, wins: 2581, losses: 2156, ties: 85, winPct: 54.49 },
    outOfSampleWinPct: 54.49,
    v1WinPct: 50,
  },
  "15m": {
    scope: "Walk-forward test 7 Nov–19 Dec 2026 (42 din, 6 haftay, 20 pairs) · 15m · setup + ML model ki razamandi · Yahoo/Coinbase · entry agli candle ke open par · ties win% se bahar · EUR/USD aur 21:00 UTC ke baad forex bahar, trade honay wali candle samet · news blackout is test mein nahi tha, wo alag se lagta hai · ye timeframe kamzor hai: model yahan setups ko tarteeb nahi de pata, is liye bot 15m par mazboot darja deta hi nahi · purana v1 engine is timeframe par naapa nahi gaya, 50% sirf sikka hai",
    forex: { total: 2530, wins: 1322, losses: 1171, ties: 37, winPct: 53.03 },
    crypto: { total: 847, wins: 472, losses: 369, ties: 6, winPct: 56.12 },
    overall: { total: 3377, wins: 1794, losses: 1540, ties: 43, winPct: 53.81 },
    outOfSampleWinPct: 53.81,
    v1WinPct: 50,
  },
  "30m": {
    scope: "Walk-forward test 7 Nov–19 Dec 2026 (42 din, 6 haftay, 20 pairs) · 30m · setup + ML model ki razamandi · Yahoo/Coinbase · entry agli candle ke open par · ties win% se bahar · EUR/USD aur 21:00 UTC ke baad forex bahar, trade honay wali candle samet · news blackout is test mein nahi tha, wo alag se lagta hai · sample chhota hai (1,758 non-tie, crypto sirf 370) aur haftay 46.6% se 58.9% tak gaye, to asal number aasani se 51% ya 56% ho sakta hai · purana v1 engine is timeframe par naapa nahi gaya, 50% sirf sikka hai",
    forex: { total: 1401, wins: 731, losses: 657, ties: 13, winPct: 52.67 },
    crypto: { total: 371, wins: 208, losses: 162, ties: 1, winPct: 56.22 },
    overall: { total: 1772, wins: 939, losses: 819, ties: 14, winPct: 53.41 },
    outOfSampleWinPct: 53.41,
    v1WinPct: 50,
  },
} as const;

/** ADX(14), Wilder. Display/regime only — the backtest found no ADX cut
 * that improved the exhaustion setup in both halves, so ADX never vetoes. */
function adxSeries(candles: Candle[], len = 14): (number | null)[] {
  const out: (number | null)[] = new Array(candles.length).fill(null);
  let trS = 0;
  let pS = 0;
  let mS = 0;
  const dxs: number[] = [];
  for (let i = 1; i < candles.length; i++) {
    const a = candles[i];
    const b = candles[i - 1];
    if (!a || !b) continue;
    const tr = Math.max(a.h - a.l, Math.abs(a.h - b.c), Math.abs(a.l - b.c));
    const up = a.h - b.h;
    const dn = b.l - a.l;
    const pdm = up > dn && up > 0 ? up : 0;
    const mdm = dn > up && dn > 0 ? dn : 0;
    if (i <= len) {
      trS += tr; pS += pdm; mS += mdm;
      if (i < len) continue;
    } else {
      trS = trS - trS / len + tr;
      pS = pS - pS / len + pdm;
      mS = mS - mS / len + mdm;
    }
    if (!trS) continue;
    const pdi = (100 * pS) / trS;
    const mdi = (100 * mS) / trS;
    const dx = pdi + mdi === 0 ? 0 : (100 * Math.abs(pdi - mdi)) / (pdi + mdi);
    dxs.push(dx);
    if (dxs.length === len) out[i] = dxs.reduce((x, y) => x + y, 0) / len;
    else if (dxs.length > len && out[i - 1] != null) out[i] = ((out[i - 1] as number) * (len - 1) + dx) / len;
  }
  return out;
}

type ExhaustionCheck = {
  key: "rsi" | "body" | "ema50" | "setup" | "ml";
  label: string;
  points: number; // 0, 1 or 2 toward `side`
  side: "BUY" | "SELL" | null;
};

type Exhaustion = {
  buy: number;
  sell: number;
  score: number;
  direction: "BUY" | "SELL" | null; // fade direction when score>=1 and no tie
  rsi: number | null;
  bodyAtr: number;
  trendDistAtr: number;
  atr: number;
  atrPct: number; // ATR percentile vs previous 200 bars
  adx: number | null;
  checks: ExhaustionCheck[];
};

/**
 * Exhaustion score at bar i. Three independent stretch measures:
 *   RSI(14)     <35/>65 = 1, <25/>75 = 2
 *   candle body >=0.8 ATR(10) against the fade = 1, >=1.3 = 2
 *   EMA50 gap   price >=2.5 ATR from EMA50 = 1
 * Identical to backtest/rules.mjs — if one changes, change both and rerun.
 */
function exhaustionAt(candles: Candle[], ind: Indicators, i: number, adx: (number | null)[]): Exhaustion | null {
  const cd = candles[i];
  const atr = ind.atr[i];
  if (!cd || !atr) return null;
  const rsi = ind.rsi[i] ?? null;
  const bodyAtr = (cd.c - cd.o) / atr;
  const trendDistAtr = (cd.c - (ind.emaTrend[i] ?? cd.c)) / atr;
  let below = 0;
  let tot = 0;
  for (let j = Math.max(0, i - 200); j < i; j++) {
    const a = ind.atr[j];
    if (a != null) { tot++; if (a < atr) below++; }
  }
  const checks: ExhaustionCheck[] = [];
  let buy = 0;
  let sell = 0;
  const add = (key: ExhaustionCheck["key"], label: string, points: number, side: "BUY" | "SELL" | null) => {
    checks.push({ key, label, points, side });
    if (side === "BUY") buy += points;
    if (side === "SELL") sell += points;
  };
  if (rsi != null && rsi < 35) add("rsi", `RSI ${rsi.toFixed(0)} — oversold, bechne wale thak gaye`, rsi < 25 ? 2 : 1, "BUY");
  else if (rsi != null && rsi > 65) add("rsi", `RSI ${rsi.toFixed(0)} — overbought, khareedne wale thak gaye`, rsi > 75 ? 2 : 1, "SELL");
  else add("rsi", `RSI ${rsi == null ? "—" : rsi.toFixed(0)} — beech mein, koi stretch nahi`, 0, null);

  if (bodyAtr <= -0.8) add("body", `Candle ki body ${Math.abs(bodyAtr).toFixed(1)}x ATR neeche — ek hi candle mein bohat gira`, bodyAtr <= -1.3 ? 2 : 1, "BUY");
  else if (bodyAtr >= 0.8) add("body", `Candle ki body ${bodyAtr.toFixed(1)}x ATR upar — ek hi candle mein bohat charha`, bodyAtr >= 1.3 ? 2 : 1, "SELL");
  else add("body", `Candle ki body ${Math.abs(bodyAtr).toFixed(1)}x ATR — aam candle hai`, 0, null);

  if (trendDistAtr <= -2.5) add("ema50", `Price EMA50 se ${Math.abs(trendDistAtr).toFixed(1)}x ATR neeche — mean se door`, 1, "BUY");
  else if (trendDistAtr >= 2.5) add("ema50", `Price EMA50 se ${trendDistAtr.toFixed(1)}x ATR upar — mean se door`, 1, "SELL");
  else add("ema50", `Price EMA50 ke qareeb hai (${Math.abs(trendDistAtr).toFixed(1)}x ATR)`, 0, null);

  return {
    buy, sell,
    score: Math.max(buy, sell),
    direction: buy > sell ? "BUY" : sell > buy ? "SELL" : null,
    rsi, bodyAtr, trendDistAtr, atr,
    atrPct: tot ? Math.round((100 * below) / tot) : 50,
    adx: adx[i] ?? null,
    checks,
  };
}

type NoTradeCode =
  | "no_setup" | "low_volatility" | "news_blackout" | "market_closed"
  | "data_unreliable" | "htf_against" | "structure_unclear"
  | "ml_filter" | "session_excluded";

type BinaryDecision = {
  // SIGNAL ka matlab ab sirf itna hai ke direction hai. Wo trade ke qabil
  // hai ya nahi, ye `tier` kehta hai — KAMZOR bhi SIGNAL hai, aur UI usay
  // signal ki tarah pesh nahi karti.
  kind: "SIGNAL" | "NO_TRADE";
  direction: "BUY" | "SELL" | null;
  tier: Tier | null;
  tierStats: { winPct: number; n: number; scope: string } | null;
  setupKind: "candidate" | "near" | "ml_only" | null;
  rank: number | null;
  /** DXY: maloomat wali row, ranking se bahar (Quotex par trade nahi hota). */
  infoOnly: boolean;
  /** MTG chance sirf jahan backtest mein breakeven se upar naapa gaya. */
  mtg: { winPct: number; n: number } | null;
  strength: "kamzor" | "medium" | "mazboot" | null;
  score: number; // exhaustion score, display only — the gate may be mean-reversion
  // Always null on the wire. The model's raw ranking score is not a win
  // probability (a 0.55 score delivered ~53-55%), so it stays inside
  // server/src/ml.ts and the UI shows a strength word plus the measured
  // backtest instead.
  probability: number | null;
  decisionSource: "rules" | "ml";
  reasonCode: NoTradeCode | null;
  reason: string | null; // Roman Urdu, user-facing
  warnings: string[];
  checks: ExhaustionCheck[];
  htfAgree: number;
  htfTotal: number;
  htf: { label: string; dir: -1 | 0 | 1 | null }[];
  exhaustion: Exhaustion;
};

/**
 * Direction yahin tay hoti hai, aur data ho to direction hamesha milti hai.
 *
 * Tartib wohi hai jo test hui thi: pehle rukawatein (kharab feed, news
 * blackout, model ki apni pair/session bandishen), phir gate, phir darja.
 * Jo cheez badli hai wo ye hai ke gate band honay ya score kam honay par
 * jawab khaali nahi aata — wo candle KAMZOR ban kar apne naape hue Win%
 * ke saath dikhti hai. Rukawat par direction phir bhi nahi banti: EUR/USD
 * ki Yahoo feed 27% candles par tie deti hai aur model ne rollover forex
 * kabhi dekha hi nahi, to wahan direction banana andaza hoga.
 *
 * Volatility yahan sirf warning hai, rukawat nahi, aur purana lafz bhi
 * gaya. "Market soya hua hai" wala label eligible candles ke 13-23% par
 * lag jata tha aur raat 11 se 1 PKT — jab Pakistani member sab se zyada
 * baithta hai — forex ki 53-78% candles us mein chali jati theen, kyunke
 * muqabla pichli 200 candles se tha jin mein New York ka shor shamil tha.
 * Market aam thi, sirf muqabla ghantay bhar pehle ke shor se ho raha tha.
 * Wo label pre-alert bhi kha jata tha: low-volatility par early return
 * us qareebi setup ko dekhta hi nahi tha jis par warna TAYYAR RAHO banta.
 * Asal gate ke andar ATR ki apni hadd pehle se hai (ml/inference.js) aur
 * 5m par wo apna kaam kar rahi thi, is liye yahan doosri hadd nahi hai.
 *
 * `model` na diya jaye to rule akela chalta hai — backtest fixtures isi
 * tarah bulatay hain, aur wahan darja nahi banta kyunke darjon ka naap ML
 * wali configuration par hua tha. Live raasta hamesha assessment deta hai,
 * aur model jawab na de to fail closed hota hai.
 */
function decideBinary(args: {
  symbol: SymbolId;
  interval: string;
  candleTimeMs: number;
  intervalSec: number;
  htfs: HtfSeries[];
  exhaustion: Exhaustion;
  newsBlock: string | null; // Urdu reason when a high-impact event is in the window
  newsWarning: string | null;
  /** Delayed feed (gold/silver): direction KAMZOR + ye warning. */
  feedWarning?: string | null;
  model?: MlAssessment;
}): BinaryDecision {
  const { exhaustion: ex, model } = args;
  const closeTime = args.candleTimeMs + args.intervalSec * 1000;
  const htf = args.htfs.map((h) => ({ label: h.label, dir: htfDirAt(h, closeTime) }));
  const warnings: string[] = [];
  if (args.newsWarning) warnings.push(args.newsWarning);
  if (ex.atrPct < SIGNAL_RULES.minAtrPct)
    warnings.push(
      `Volatility pichli 200 candles ke muqablay mein kam hai (neeche ${Math.max(1, ex.atrPct)}% mein). Ye aksar waqt ka asar hota hai — New York ke shor ke baad aam market bhi soyi hui lagti hai — is liye bot is par trade nahi rokta, bas bata raha hai ke candle chhoti band ho sakti hai.`);

  const assessed = model?.status === "assessed" ? model : null;
  const checks: ExhaustionCheck[] = [...ex.checks];
  if (assessed?.kind === "candidate") {
    checks.push({
      key: "setup", points: 0, side: assessed.direction,
      label: assessed.gate === "mean_reversion"
        ? "Setup: price Bollinger band se bahar hai aur RSI bhi extreme par hai — band ke andar wapas aane wala setup"
        : "Setup: candle thak chuki hai (exhaustion) — stretch ke khilaf wala setup",
    });
    checks.push({
      key: "ml", points: 0, side: assessed.direction,
      label: assessed.tier === "mazboot"
        ? "ML: model ne is setup ko upar wale hisse mein rakha hai"
        : assessed.tier === "theek"
          ? "ML: setup darjay ki hadd tak pohncha hai"
          : "ML: setup bana, lekin model ke hisaab se ye kamzor hissa hai",
    });
  } else if (assessed?.kind === "near") {
    checks.push({
      key: "setup", points: 0, side: assessed.direction,
      label: `Qareebi setup: stretch ${assessed.stretch} points hai, mukammal setup se ek qadam peeche`,
    });
  } else if (assessed) {
    checks.push({
      key: "setup", points: 0, side: null,
      label: "Koi setup nahi — price kahin stretched nahi hai aur Bollinger band ke andar hai. Direction sirf model ki hai, aur test mein wo sikka ke qareeb thi",
    });
  }

  const base = {
    score: assessed?.stretch ?? ex.score, probability: null as number | null,
    decisionSource: (model ? "ml" : "rules") as "rules" | "ml", warnings, checks,
    htfAgree: 0, htfTotal: htf.length, htf, exhaustion: ex,
    tier: null as Tier | null,
    tierStats: null as BinaryDecision["tierStats"],
    setupKind: null as BinaryDecision["setupKind"],
    rank: null as number | null,
    infoOnly: args.symbol === "DXY",
    mtg: null as { winPct: number; n: number } | null,
  };
  const blocked = (reasonCode: NoTradeCode, reason: string): BinaryDecision => ({
    ...base, kind: "NO_TRADE", direction: null, strength: null, reasonCode, reason,
  });

  // Azan ki hidayat 22 Dec 2026: GENERATE par signal MUST, grade ke saath.
  // Rukawatein (kharab 1m feed, news blackout, rollover, untrained pair)
  // ab direction nahi rokti — darja KAMZOR ho jata hai aur wajah warning
  // mein saaf aati hai ke is par trade mat lo. Sirf market band ya data
  // bilkul na ho to jawab khaali jata hai, aur wo binaryStateFor mein hai.
  const forceKamzor: string[] = [];
  if (args.interval === "1m" && BAD_1M_PAIRS.includes(args.symbol))
    forceKamzor.push("Is pair ki 1m feed asli 1m nahi hai (Yahoo har 2 minute par ya wahi purani price deta hai) — ye direction sab se kamzor darjay ki hai, is par trade mat lo. 5m behtar hai.");
  if (args.newsBlock)
    forceKamzor.push(`${args.newsBlock} News ke waqt direction sirf maloomat hai, sab se kamzor darja — is candle par trade mat lo.`);
  if (assessed?.warning) forceKamzor.push(assessed.warning);
  if (args.feedWarning) forceKamzor.push(args.feedWarning);
  if (model?.status === "unavailable") {
    // Model jawab na de tab bhi direction milegi: exhaustion ka rukh, warna
    // HTF ki aksariyat, warna aakhri candle ka rukh. Darja KAMZOR, wajah saaf.
    const dir: "BUY" | "SELL" = ex.direction
      ?? (htf.filter((h) => h.dir === 1).length > htf.filter((h) => h.dir === -1).length ? "BUY" : "SELL");
    const want: -1 | 1 = dir === "BUY" ? 1 : -1;
    return {
      ...base, kind: "SIGNAL", direction: dir, tier: "kamzor",
      tierStats: TIERS[args.interval as BinaryInterval].stats.kamzor ? { ...TIERS[args.interval as BinaryInterval].stats.kamzor!, scope: TIERS[args.interval as BinaryInterval].scope } : null, setupKind: null, rank: 1,
      strength: "kamzor", reasonCode: null, reason: null,
      warnings: [...warnings, ...forceKamzor,
        `Model is waqt jawab nahi de raha (${model.reason}) — ye direction sirf candle ke rukh se hai, sab se kamzor darja, is par trade mat lo.`],
      htfAgree: htf.filter((h) => h.dir === want).length,
    };
  }

  if (!assessed) {
    // Rule akela, sirf backtest fixtures ke liye. Darja yahan nahi banta.
    const ruleDir = ex.score >= SIGNAL_RULES.minScore && ex.direction
      && (ex.direction === "BUY" ? ex.sell === 0 : ex.buy === 0) ? ex.direction : null;
    if (!ruleDir) return blocked("no_setup", "Koi setup nahi.");
    const want: -1 | 1 = ruleDir === "BUY" ? 1 : -1;
    const against = htf.filter((h) => h.dir === -want).length;
    return {
      ...base, kind: "SIGNAL", direction: ruleDir, reasonCode: null, reason: null,
      htfAgree: htf.filter((h) => h.dir === want).length,
      strength: against === 0 ? "mazboot" : ex.score >= 4 || against < htf.length ? "medium" : "kamzor",
    };
  }

  const want: -1 | 1 = assessed.direction === "BUY" ? 1 : -1;
  const tier = forceKamzor.length ? ("kamzor" as const) : assessed.tier;
  // MTG naap (22 Dec 2026, 6 OOS folds): sirf 5m crypto MAZBOOT/THEEK par
  // pehli haar ke baad agli candle same direction breakeven (54.1%) se upar
  // jeeti — MAZBOOT 57.4% (n=343 haar), THEEK 56.5% (n=1,853). Forex 53.0%,
  // KAMZOR 50.6%, baqi timeframes breakeven se neeche — wahan MTG nahi.
  const mtg = args.interval === "5m" && ["BTC-USD", "ETH-USD", "SOL-USD"].includes(args.symbol)
    ? tier === "mazboot" ? { winPct: 57.4, n: 343 }
      : tier === "theek" ? { winPct: 56.5, n: 1853 } : null
    : null;
  return {
    ...base, mtg, kind: "SIGNAL", direction: assessed.direction,
    tier, tierStats: forceKamzor.length ? (TIERS[args.interval as BinaryInterval].stats.kamzor ? { ...TIERS[args.interval as BinaryInterval].stats.kamzor!, scope: TIERS[args.interval as BinaryInterval].scope } : null) : assessed.tierStats,
    setupKind: assessed.kind, rank: forceKamzor.length ? Math.min(assessed.rank, 1.09) : assessed.rank,
    warnings: [...warnings, ...forceKamzor],
    // Purana field, darjay se hi banta hai taake koi purana client alag
    // baat na kahay. HTF maloomat hai, label nahi — us milay julay label
    // ko kisi test ne parkha hi nahi tha.
    strength: tier === "theek" ? "medium" : tier,
    reasonCode: null, reason: null,
    htfAgree: htf.filter((h) => h.dir === want).length,
  };
}


/** EMA-stack trend direction per closed candle of a higher-timeframe series. */
function htfSeriesFrom(label: string, candles: Candle[], intervalSec: number, nowMs: number): HtfSeries {
  let closedCount = 0;
  for (const cd of candles) {
    if (cd.t + intervalSec * 1000 <= nowMs) closedCount++;
    else break;
  }
  const closed = candles.slice(0, closedCount);
  const closes = closed.map((c) => c.c);
  const ef = emaSeries(closes, 9);
  const es = emaSeries(closes, 21);
  const et = emaSeries(closes, 50);
  const points: HtfSeries["points"] = [];
  for (let j = 0; j < closed.length; j++) {
    const cd = closed[j];
    const a = ef[j];
    const b = es[j];
    const c50 = et[j];
    if (!cd || a == null || b == null || c50 == null) continue;
    const dir: -1 | 0 | 1 = a > b && cd.c > c50 ? 1 : a < b && cd.c < c50 ? -1 : 0;
    points.push({ closeTime: cd.t + intervalSec * 1000, dir });
  }
  return { label, points };
}

/** Confirmed pivot points (index + price) over CLOSED candles up to `upto`.
 * A pivot at index i is only usable once i+5 <= upto, so zones/levels built
 * from these never look into the future and never repaint. */
function pivotPoints(
  candles: Candle[],
  upto: number,
): { lows: { idx: number; price: number }[]; highs: { idx: number; price: number }[] } {
  const lows: { idx: number; price: number }[] = [];
  const highs: { idx: number; price: number }[] = [];
  const L = 5;
  for (let i = L; i + L <= upto; i++) {
    const cd = candles[i];
    if (!cd) continue;
    let isHigh = true;
    let isLow = true;
    for (let j = i - L; j <= i + L; j++) {
      if (j === i) continue;
      const o = candles[j];
      if (!o) continue;
      if (o.h >= cd.h) isHigh = false;
      if (o.l <= cd.l) isLow = false;
    }
    if (isHigh) highs.push({ idx: i, price: cd.h });
    if (isLow) lows.push({ idx: i, price: cd.l });
  }
  return { lows, highs };
}

/** Pivot highs/lows over CLOSED candles up to index `upto` (pivot needs 5 right bars, all closed). */
function pivotLevels(candles: Candle[], upto: number): { supports: number[]; resistances: number[] } {
  const pts = pivotPoints(candles, upto);
  return {
    supports: pts.lows.map((p) => p.price),
    resistances: pts.highs.map((p) => p.price),
  };
}

// ---------------------------------------------------------------------------
// Supply / Demand zones = Buyer / Seller zones.
// Demand (Buyer) zone: pivot-low candle ka band — neeche body-top se low tak,
// jahan se buyers ne pehle price ko upar dhakela tha.
// Supply (Seller) zone: pivot-high candle ka band — body-bottom se high tak,
// jahan se sellers ne pehle price ko neeche dhakela tha.
// ---------------------------------------------------------------------------

type Zone = { top: number; bottom: number };

function allZones(candles: Candle[], upto: number): { demand: Zone[]; supply: Zone[] } {
  const pts = pivotPoints(candles, upto);
  const demand: Zone[] = [];
  const supply: Zone[] = [];
  for (const p of pts.lows) {
    const cd = candles[p.idx];
    if (!cd) continue;
    demand.push({ top: Math.max(cd.o, cd.c), bottom: cd.l });
  }
  for (const p of pts.highs) {
    const cd = candles[p.idx];
    if (!cd) continue;
    supply.push({ top: cd.h, bottom: Math.min(cd.o, cd.c) });
  }
  return { demand, supply };
}

/** Chart ke liye price ke sab se qareeb 2 demand + 2 supply zones, aur price
 * abhi kis zone ke andar hai (demand / supply / none). */
function sdZones(
  candles: Candle[],
  upto: number,
  price: number,
): { demand: Zone[]; supply: Zone[]; priceZone: "demand" | "supply" | "none" } {
  const { demand, supply } = allZones(candles, upto);
  const inside = (z: Zone) => price >= z.bottom && price <= z.top;
  const priceZone: "demand" | "supply" | "none" = demand.some(inside)
    ? "demand"
    : supply.some(inside)
      ? "supply"
      : "none";
  const nearest = (zones: Zone[], side: "demand" | "supply"): Zone[] => {
    const relevant = zones.filter((z) => inside(z) || (side === "demand" ? z.top <= price : z.bottom >= price));
    const sorted = [...relevant].sort((a, b) => {
      const da = inside(a) ? 0 : Math.abs(price - (side === "demand" ? a.top : a.bottom));
      const db = inside(b) ? 0 : Math.abs(price - (side === "demand" ? b.top : b.bottom));
      return da - db;
    });
    const kept: Zone[] = [];
    for (const z of sorted) {
      if (kept.some((k) => z.top >= k.bottom && z.bottom <= k.top)) continue; // overlap wala duplicate zone skip
      kept.push(z);
      if (kept.length >= 2) break;
    }
    return kept;
  };
  return { demand: nearest(demand, "demand"), supply: nearest(supply, "supply"), priceZone };
}

function nearestLevels(
  candles: Candle[],
  upto: number,
  price: number,
): { support: number | null; resistance: number | null; supports: number[]; resistances: number[] } {
  const { supports, resistances } = pivotLevels(candles, upto);
  const below = supports.filter((s) => s < price).sort((a, b) => b - a);
  const above = resistances.filter((r) => r > price).sort((a, b) => a - b);
  // Keep the 3 nearest on each side for the chart, nearest-first.
  return {
    support: below[0] ?? null,
    resistance: above[0] ?? null,
    supports: below.slice(0, 3),
    resistances: above.slice(0, 3),
  };
}

// ---------------------------------------------------------------------------
// Coinbase fetch
// ---------------------------------------------------------------------------

async function fetchCandles(symbol: CryptoId, granularity: number, wanted = 320): Promise<Candle[]> {
  // Coinbase caps a request at 300 candles, and an aggregated timeframe
  // needs far more source candles than that (320 4H candles is 1,280 hourly
  // ones). Page backwards until we have enough; the first request carries no
  // start/end so the forming candle is in it.
  const byTime = new Map<number, Candle>();
  let end = Date.now();
  for (let page = 0; page < 8 && byTime.size < wanted; page++) {
    const batch = await fetchCoinbasePage(symbol, granularity, page === 0 ? null : end);
    if (!batch.length) break;
    for (const cd of batch) byTime.set(cd.t, cd);
    const oldest = Math.min(...batch.map((c) => c.t));
    if (oldest >= end) break;
    end = oldest;
  }
  return [...byTime.values()].sort((a, b) => a.t - b.t).slice(-wanted);
}

async function fetchCoinbasePage(symbol: CryptoId, granularity: number, endMs: number | null): Promise<Candle[]> {
  // Cache-buster, and it isn't optional: Coinbase's CDN served a HIT with
  // age=154s on 19 Dec 2026, so the "forming" 1m candle was three minutes
  // old and crypto 1m said the market was closed. With it, MISS and the
  // forming candle is there.
  const window = endMs == null ? "" : `&start=${new Date(endMs - 300 * granularity * 1000).toISOString()}&end=${new Date(endMs).toISOString()}`;
  const url = `https://api.exchange.coinbase.com/products/${symbol}/candles?granularity=${granularity}${window}&_=${Date.now()}`;
  const res = await fetch(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`Coinbase se data nahi mila (HTTP ${res.status}). Thori dair baad dobara try karo.`);
  const raw = (await res.json()) as unknown;
  if (!Array.isArray(raw)) throw new Error("Coinbase se ghalat data aaya. Dobara try karo.");
  const candles: Candle[] = [];
  for (const row of raw) {
    if (!Array.isArray(row) || row.length < 6) continue;
    const [t, l, h, o, c, v] = row as number[];
    if ([t, l, h, o, c, v].some((n) => typeof n !== "number" || !Number.isFinite(n))) continue;
    candles.push({ t: (t as number) * 1000, o: o as number, h: h as number, l: l as number, c: c as number, v: v as number });
  }
  candles.sort((a, b) => a.t - b.t); // oldest first
  return candles;
}

// ---------------------------------------------------------------------------
// Kraken fetch — crypto ka backup raasta
//
// 19 Dec 2026 ko Coinbase Exchange maintenance par gaya (HTTP 503) aur
// crypto poori tarah band ho gaya, kyunke bot ke paas dusra raasta tha hi
// nahi. Kraken ka public OHLC usi waqt chal raha tha. Coinbase phir bhi
// pehla raasta hai, kyunke model aur backtest usi data par hue thay;
// Kraken sirf tab aata hai jab Coinbase jawab na de, khaali de, ya purani
// candles de. Screen par source wahi likha jata hai jahan se candles
// asal mein aayen.
//
// Kraken ki hadd, 19 Dec 2026 ko asal requests se naapi hui: har jawab mein
// zyada se zyada 721 candles, aur `since` purana rakhnay se bhi is se
// peechay ki history nahi milti. Intervals native hain 1/5/15/30/60/240
// minute, saaray epoch-aligned, to sirf 10m ko 5m se aggregate karna
// parta hai (721 5m candles se 360 10m banti hain, model ko 200 chahiyein).
// 30m aur 4H native lenay se 320 candles aaraam se aa jati hain, jabke
// 1H se 4H bananay par sirf 180 banti theen.
// ---------------------------------------------------------------------------

const KRAKEN_PAIRS: Record<CryptoId, string> = {
  "BTC-USD": "XBTUSD",
  "ETH-USD": "ETHUSD",
  "SOL-USD": "SOLUSD",
};

async function fetchKrakenCandles(symbol: CryptoId, intervalMin: number): Promise<Candle[]> {
  const url = `https://api.kraken.com/0/public/OHLC?pair=${KRAKEN_PAIRS[symbol]}&interval=${intervalMin}`;
  const res = await fetch(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`Kraken se data nahi mila (HTTP ${res.status}).`);
  const raw = (await res.json()) as {
    error?: string[];
    result?: Record<string, unknown>;
  };
  if (raw.error?.length) throw new Error(`Kraken ne mana kar diya: ${raw.error.join(", ")}.`);
  // Result ki key Kraken ki apni spelling hai (XXBTZUSD, XETHZUSD, SOLUSD)
  // aur us ke saath ek `last` bhi aata hai, to key andaazay se nahi lete.
  const key = Object.keys(raw.result ?? {}).find((k) => k !== "last");
  const rows = key ? raw.result?.[key] : null;
  if (!Array.isArray(rows)) throw new Error("Kraken se ghalat data aaya.");
  const candles: Candle[] = [];
  for (const row of rows) {
    if (!Array.isArray(row) || row.length < 7) continue;
    // [time, open, high, low, close, vwap, volume, count] — qeematein string hain.
    const t = Number(row[0]);
    const [o, h, l, c] = [Number(row[1]), Number(row[2]), Number(row[3]), Number(row[4])];
    const v = Number(row[6]);
    if (![t, o, h, l, c, v].every(Number.isFinite)) continue;
    candles.push({ t: t * 1000, o, h, l, c, v });
  }
  candles.sort((a, b) => a.t - b.t);
  if (!candles.length) throw new Error("Kraken se candles nahi aayen.");
  return candles;
}

/** Aakhri candle itni purani hai ke usay live kehna jhoot hoga. */
function candlesTooOld(candles: Candle[], intervalSec: number): boolean {
  const last = candles[candles.length - 1];
  if (!last) return true;
  // Chalti candle maujood honi chahiye. Ek candle ki der boundary par aam
  // hai, do se zyada ka matlab hai feed ruk gayi hai.
  return Date.now() - last.t > intervalSec * 1000 * 2;
}

// ---------------------------------------------------------------------------
// Yahoo Finance fetch (live forex candles)
// ---------------------------------------------------------------------------

/** Har ticker ke aakhri tick ki umar (second), fetch ke waqt naapi gayi. */
const yahooTickAgeSec = new Map<string, number>();

async function fetchYahooCandles(ticker: string, interval: string, intervalSec: number,
  opts: { range?: string; keep?: number } = {}): Promise<Candle[]> {
  const range = opts.range ?? (interval === "1m" ? "2d" : interval === "60m" ? "1mo" : "5d");
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?interval=${interval}&range=${range}`;
  const res = await fetch(url, {
    headers: { accept: "application/json", "user-agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36" },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`Yahoo Finance se data nahi mila (HTTP ${res.status}). Thori dair baad dobara try karo.`);
  const raw = (await res.json()) as {
    chart?: {
      result?: Array<{
        timestamp?: number[];
        meta?: { regularMarketTime?: number };
        indicators?: { quote?: Array<{ open?: (number | null)[]; high?: (number | null)[]; low?: (number | null)[]; close?: (number | null)[]; volume?: (number | null)[] }> };
      }> | null;
    };
  };
  const result = raw.chart?.result?.[0];
  // Tick ki asal umar. Gold/silver/DXY ki Yahoo feed 10 minute delayed hai
  // (22 Dec 2026 live naapa gaya) — candle ka open time fresh lagta hai
  // lekin price purani hoti hai. Staleness isi se naapi jayegi.
  const tickSec = result?.meta?.regularMarketTime;
  if (typeof tickSec === "number" && Number.isFinite(tickSec))
    yahooTickAgeSec.set(ticker, Math.max(0, Math.round(Date.now() / 1000 - tickSec)));
  const ts = result?.timestamp ?? [];
  const quote = result?.indicators?.quote?.[0];
  if (!quote || ts.length === 0) throw new Error("Yahoo Finance se candles nahi aayen. Dobara try karo.");
  // Yahoo timestamps are epoch-aligned except the still-forming last candle;
  // floor every timestamp to its interval boundary so closed/forming logic
  // and the client countdown agree.
  const byTime = new Map<number, Candle>();
  for (let i = 0; i < ts.length; i++) {
    const o = quote.open?.[i];
    const h = quote.high?.[i];
    const l = quote.low?.[i];
    const c = quote.close?.[i];
    const tsec = ts[i];
    if (tsec == null || o == null || h == null || l == null || c == null) continue;
    if (![o, h, l, c].every((n) => Number.isFinite(n))) continue;
    const t = Math.floor(tsec / intervalSec) * intervalSec * 1000;
    const existing = byTime.get(t);
    if (existing && h === l) {
      // Yahoo bucket candle ke baad ek degenerate tick bar bhejta hai
      // (o=h=l=c=tick, timestamp boundary par nahi). Pehle ye floor ho kar
      // asal bucket candle ko overwrite kar deta tha — open/high/low zaya,
      // provisional hisaab banayi hui candle par. Ab tick sirf close ko
      // update karta hai aur range ko barha sakta hai, ghata nahi sakta.
      existing.c = c;
      existing.h = Math.max(existing.h, c);
      existing.l = Math.min(existing.l, c);
    } else if (!existing || h !== l) {
      byTime.set(t, { t, o, h, l, c, v: quote.volume?.[i] ?? 0 });
    }
  }
  const sorted = [...byTime.values()].sort((a, b) => a.t - b.t);
  // Yahoo's 1m FX feed is close-only: open/high/low all equal the close
  // (verified — 0 of 1861 EUR/USD 1m bars had a real range; 5m/15m mostly
  // do). For any degenerate bar (h === l), rebuild the minimum honest range
  // from the real closes: open = previous close, high/low = the extremes of
  // the two closes. The close series itself is untouched real market data.
  for (let i = 0; i < sorted.length; i++) {
    const cd = sorted[i];
    if (!cd || cd.h !== cd.l) continue;
    const prevClose = i > 0 ? (sorted[i - 1]?.c ?? cd.c) : cd.c;
    cd.o = prevClose;
    cd.h = Math.max(prevClose, cd.c);
    cd.l = Math.min(prevClose, cd.c);
  }
  // Keep the newest ~320 by default, matching the Coinbase history depth and
  // backtest copy. Aggregated timeframes ask for more source candles, since
  // 320 five-minute bars only make 160 ten-minute ones and the model wants 200.
  return sorted.slice(-(opts.keep ?? 320));
}


// ---------------------------------------------------------------------------
// Gold/Silver fresh spot feed (22 Dec 2026 live naapa gaya)
// Yahoo GC=F/SI=F 10 minute delayed + futures basis ~$21 oopar tha — signal
// ghalat honay ki sab se bari wajah. Ab chain:
//   1) biquote.io asal XAUUSD/XAGUSD spot candles (tick age 0-3s), Swissquote
//      bank feed se cross-check (farq gold $3 / silver $0.05 se zyada ho to
//      biquote par bharosa nahi).
//   2) OKX XAU/XAG perpetual candles, spot basis ghata kar (premium gold
//      ~+$6-7, silver ~+$0.08; direction wahi, level asal spot par).
//   3) Yahoo delayed — sirf aakhri raasta, KAMZOR + warning ke saath.
// ---------------------------------------------------------------------------

/** Metal feed ke aakhri tick ki umar (second), symbol ke hisaab se. */
const metalTickAgeSec = new Map<string, number>();

async function fetchSwissquoteMid(symbol: "XAU/USD" | "XAG/USD"): Promise<number | null> {
  try {
    const pair = symbol === "XAU/USD" ? "XAU/USD" : "XAG/USD";
    const res = await fetch(`https://forex-data-feed.swissquote.com/public-quotes/bboquotes/instrument/${pair}`, {
      headers: { accept: "application/json" }, signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) return null;
    const raw = (await res.json()) as Array<{ spreadProfilePrices?: Array<{ bid?: number; ask?: number }> }>;
    const q = raw[0]?.spreadProfilePrices?.[0];
    if (q?.bid == null || q?.ask == null) return null;
    return (q.bid + q.ask) / 2;
  } catch { return null; }
}

async function fetchBiquoteCandles(symbol: "XAU/USD" | "XAG/USD", interval: string, limit: number): Promise<Candle[]> {
  const code = symbol === "XAU/USD" ? "XAUUSD" : "XAGUSD";
  const [ohlcRes, latestRes, swissMid] = await Promise.all([
    fetch(`https://biquote.io/api/${code}/ohlc?interval=${interval}&limit=${limit}`, {
      headers: { accept: "application/json" }, signal: AbortSignal.timeout(8000),
    }),
    fetch(`https://biquote.io/api/latest?symbols=${code}`, {
      headers: { accept: "application/json" }, signal: AbortSignal.timeout(6000),
    }).catch(() => null),
    fetchSwissquoteMid(symbol),
  ]);
  if (!ohlcRes.ok) throw new Error(`biquote HTTP ${ohlcRes.status}`);
  const raw = (await ohlcRes.json()) as { bars?: Array<{ openTime: string; open: number; high: number; low: number; close: number; tickVolume?: number }> };
  const bars = raw.bars ?? [];
  if (bars.length < 50) throw new Error("biquote candles kam hain");
  // Validation: stale/age aur Swissquote se farq.
  let age = 0; let mid: number | null = null;
  if (latestRes?.ok) {
    const latest = (await latestRes.json()) as Record<string, { mid?: number; stale?: boolean; quoteAgeSeconds?: number }>;
    const q = latest[code];
    if (q) {
      age = q.quoteAgeSeconds ?? 0;
      mid = q.mid ?? null;
      if (q.stale || age > 10) throw new Error("biquote feed stale hai");
    }
  }
  if (mid != null && swissMid != null) {
    const tol = symbol === "XAU/USD" ? 3 : 0.05;
    if (Math.abs(mid - swissMid) > tol) throw new Error("biquote price Swissquote se nahi milti");
  }
  metalTickAgeSec.set(symbol, age);
  return bars
    .map((b) => ({ t: Date.parse(b.openTime), o: b.open, h: b.high, l: b.low, c: b.close, v: b.tickVolume ?? 0 }))
    .filter((c) => Number.isFinite(c.t) && [c.o, c.h, c.l, c.c].every(Number.isFinite))
    .sort((a, b) => a.t - b.t)
    .slice(-limit);
}



/** OKX purani candles (history endpoint, 2 pages) — biquote sirf ~300 bars
 * deta hai, 10m/30m aggregation ke liye history chahiye hoti hai. */
async function fetchOkxMetalHistory(symbol: "XAU/USD" | "XAG/USD", bar: string, want: number): Promise<Candle[]> {
  const inst = symbol === "XAU/USD" ? "XAU-USDT-SWAP" : "XAG-USDT-SWAP";
  const [tickRes, swissMid] = await Promise.all([
    fetch(`https://www.okx.com/api/v5/market/ticker?instId=${inst}`, {
      headers: { accept: "application/json" }, signal: AbortSignal.timeout(6000),
    }).catch(() => null),
    fetchSwissquoteMid(symbol),
  ]);
  let shift = 0;
  if (tickRes?.ok && swissMid != null) {
    const tick = (await tickRes.json()) as { data?: Array<{ last?: string }> };
    const last = Number(tick.data?.[0]?.last);
    if (Number.isFinite(last)) shift = last - swissMid;
  }
  const byTime = new Map<number, Candle>();
  let after: number | null = null;
  for (let page = 0; page < 3 && byTime.size < want; page++) {
    const url = `https://www.okx.com/api/v5/market/history-candles?instId=${inst}&bar=${bar}&limit=300${after ? `&after=${after}` : ""}`;
    const res = await fetch(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(8000) });
    if (!res.ok) break;
    const raw = (await res.json()) as { data?: string[][] };
    const rows = raw.data ?? [];
    if (!rows.length) break;
    for (const r of rows) {
      const c = { t: Number(r[0]), o: Number(r[1]) - shift, h: Number(r[2]) - shift, l: Number(r[3]) - shift, c: Number(r[4]) - shift, v: Number(r[5]) || 0 };
      if (Number.isFinite(c.t) && [c.o, c.h, c.l, c.c].every(Number.isFinite)) byTime.set(c.t, c);
    }
    after = Math.min(...rows.map((r) => Number(r[0])));
  }
  return [...byTime.values()].sort((a, b) => a.t - b.t);
}

// ---------------------------------------------------------------------------
// Shared analysis pipeline
// ---------------------------------------------------------------------------

type ForexPlan = {
  direction: "BUY" | "SELL";
  entry: number;
  entryNote: string;
  stopLoss: number;
  takeProfit1: number;
  takeProfit2: number;
  invalidation: number;
  invalidationReason: string;
  atr: number;
  rr1: number;
  rr2: number;
  slPips: number;
  tp1Pips: number;
  tp2Pips: number;
  slBasis: string;
  tpBasis: string;
  pipSize: number;
  standardLotUnits: number;
  positionSizeNote: string;
  strength: "kamzor" | "medium" | "mazboot";
  score: number;
};

function standardLotUnits(symbol: SymbolId): number {
  if (symbol === "XAU/USD") return 100; // 100 oz
  if (symbol === "XAG/USD") return 5000; // 5,000 oz
  if (symbol === "DXY") return 1;
  if (!isForex(symbol)) return 1; // 1 coin
  return 100000;
}

function positionSizeNote(symbol: SymbolId): string {
  const units = standardLotUnits(symbol);
  return isForex(symbol) && symbol !== "DXY"
    ? `Standard lot = ${units.toLocaleString("en-US")} units. Lot = risk ki raqam / (SL pips x ek pip ki qeemat). Ek pip ki qeemat account currency aur pair par hai — broker ke contract specification se confirm karo, andaza mat lagao.`
    : `Ek lot/contract = ${units} unit. Size = risk ki raqam / SL ka faasla price mein. Broker ki contract size pehle confirm karo.`;
}

function makePlan(args: {
  symbol: SymbolId;
  direction: "BUY" | "SELL";
  entry: number;
  entryNote: string;
  atr: number;
  slDist: number;
  slBasis: string;
  tpBasis: string;
  invalidationReason: string;
  strength: ForexPlan["strength"];
  score: number;
  tp1R?: number;
  tp2R?: number;
}): ForexPlan {
  const sign = args.direction === "BUY" ? 1 : -1;
  const pip = pipSize(args.symbol);
  const tp1R = args.tp1R ?? 1;
  const tp2R = args.tp2R ?? 2;
  const pips = (d: number) => Math.round((d / pip) * 10) / 10;
  return {
    direction: args.direction,
    entry: args.entry,
    entryNote: args.entryNote,
    stopLoss: args.entry - sign * args.slDist,
    takeProfit1: args.entry + sign * args.slDist * tp1R,
    takeProfit2: args.entry + sign * args.slDist * tp2R,
    invalidation: args.entry - sign * args.slDist,
    invalidationReason: args.invalidationReason,
    atr: args.atr,
    rr1: tp1R,
    rr2: tp2R,
    slPips: pips(args.slDist),
    tp1Pips: pips(args.slDist * tp1R),
    tp2Pips: pips(args.slDist * tp2R),
    slBasis: args.slBasis,
    tpBasis: args.tpBasis,
    pipSize: pip,
    standardLotUnits: standardLotUnits(args.symbol),
    positionSizeNote: positionSizeNote(args.symbol),
    strength: args.strength,
    score: args.score,
  };
}

type ForexResult = {
  interval: Timeframe;
  state: "SIGNAL" | "NO_TRADE";
  reasonCode: NoTradeCode | null;
  reason: string | null;
  warnings: string[];
  candleTime: string | null;
  plan: ForexPlan | null;
  backtestNote: string;
};

// Measured 19 Dec 2026 on every timeframe (backtest/forex-timeframes.mjs,
// ml/TIMEFRAMES-REPORT.md). The spread figure charges an assumed retail
// spread - 1 pip on majors, more on crosses, 25 cents on gold - because the
// raw result is mid-price fiction, and on the small timeframes the spread
// isn't a cost on the trade, it IS the trade. Members see the note for the
// timeframe they picked, not a flattering average.
const FOREX_BACKTEST_NOTES: Record<Timeframe, string> = {
  "1m": "Asal backtest (19 Dec 2026, sirf 10 din ka data milta hai): 5,304 trades mein TP1 pehle 50.6% dafa laga, +0.05R fi trade spread se PEHLE. 1m par SL ausatan sirf 2.0 pips ka hota hai, yani 1 pip ka spread aadha trade kha jata hai — spread ke baad forex -0.72R fi trade hai. Saaf baat: 1m forex plan spread ki wajah se paisa nahi banata, ye sirf chart parhne ke liye hai.",
  "5m": "Asal backtest (19 Dec 2026, 82 din): 14,262 trades mein TP1 pehle 50.4% dafa laga, +0.04R fi trade spread se PEHLE. SL ausatan 3.1 pips, is liye spread ke baad forex -0.47R fi trade reh jata hai. Chhote timeframe par asal dushman direction nahi, spread hai.",
  "10m": "Asal backtest (19 Dec 2026, 82 din): 7,367 trades mein TP1 pehle 50.4% dafa laga, +0.04R fi trade spread se PEHLE, spread ke baad forex -0.32R. Direction mein halka sa edge hai, lekin itna nahi ke spread ko hara sakay.",
  "15m": "Asal backtest (19 Dec 2026, 82 din): 4,961 trades mein TP1 pehle 49.7% dafa laga, +0.01R fi trade spread se PEHLE, spread ke baad forex -0.26R. Takreeban breakeven direction, spread ke baad minus. Ye munafe ka waada nahi hai; size chhota rakho aur SL hamesha lagao.",
  "30m": "Asal backtest (19 Dec 2026, 82 din): 2,458 trades mein TP1 pehle 48.6% dafa laga, -0.02R fi trade spread se pehle hi, spread ke baad forex -0.20R. Is timeframe par setup ne koi edge nahi dikhaya.",
  "1h": "Asal backtest (19 Dec 2026, poore 2 saal): 12,425 trades mein TP1 pehle 48.0% dafa laga, -0.03R fi trade spread se pehle, spread ke baad forex -0.14R. Lambi muddat ka yehi sach hai — exhaustion setup 1H par edge nahi rakhta.",
  "4h": "Asal backtest (19 Dec 2026, poore 2 saal): 2,846 trades mein TP1 pehle 48.8% dafa laga, -0.02R fi trade spread se pehle, spread ke baad forex -0.04R. Yahan spread chhota parta hai (SL ausatan 23 pips), lekin direction ka edge bhi nahi hai — sab se kam nuqsan wala timeframe, munafe wala nahi.",
};

/**
 * Forex plan on any timeframe from 1m to 4H. The maths never knew which
 * timeframe it was looking at - ATR, RSI and a 5-candle swing scale on their
 * own - so what kept this to two buttons was the type, the fetcher and the
 * backtest note, all of which are general now. What doesn't scale is the
 * spread, which is why each timeframe carries its own measured note and the
 * small ones warn about it on the plan itself.
 * Direction is the same exhaustion setup as binary
 * (15m next-candle 53.4%, 1H 53.3% in the backtest; the v1 trend engine was
 * 49.1%/49.2% there too). SL sits beyond the 5-candle swing with a 0.25 ATR
 * buffer, clamped to 0.7-2 ATR so a freak swing cannot make the risk silly.
 * TP1 = 1R, TP2 = 2R: an EMA50-distance TP1 tested no better and was harder
 * to explain. No setup, dead volatility, news or a closed market = NO TRADE.
 */
function forexPlanFromCandles(args: {
  symbol: SymbolId;
  interval: Timeframe;
  candles: Candle[];
  intervalSec: number;
  nowMs: number;
  newsBlock: string | null;
  newsWarning: string | null;
}): ForexResult {
  const { symbol, interval, candles, intervalSec, nowMs } = args;
  let closedCount = 0;
  for (const cd of candles) {
    if (cd.t + intervalSec * 1000 <= nowMs) closedCount++;
    else break;
  }
  const noTrade = (reasonCode: NoTradeCode, reason: string, candleTime: string | null = null): ForexResult => ({
    interval, state: "NO_TRADE", reasonCode, reason,
    warnings: args.newsWarning ? [args.newsWarning] : [],
    candleTime, plan: null, backtestNote: FOREX_BACKTEST_NOTES[interval],
  });
  const last = candles[candles.length - 1];
  // The timeframe stays on the list; this pair just can't answer on it,
  // because Yahoo's 1m feed here is close-only or updates every two minutes
  // and a swing-based SL off that would be fiction.
  if (interval === "1m" && ["EUR/USD", "GBP/USD", "AUD/USD", "NZD/USD"].includes(symbol))
    return noTrade("data_unreliable", "Is pair ki 1m feed asli 1m nahi hai (close-only ya har 2 minute wali), is liye is par SL/TP banana jhoot hoga. 5m ya us se upar chuno, ya doosra pair lo.");
  if (!last || closedCount < 60) return noTrade("structure_unclear", "Is timeframe par candles kam hain — plan nahi ban sakta.");
  if (nowMs - last.t > intervalSec * 1000 * 3)
    return noTrade("market_closed", "Market band hai (aakhri candle purani hai) — band market par plan banana andaza hai, signal nahi.");
  const tickAge = metalTickAgeSec.get(symbol) ?? (isForex(symbol) ? (yahooTickAgeSec.get(FOREX_TICKERS[symbol]) ?? null) : null);
  if (tickAge != null && tickAge > 180)
    return noTrade("data_unreliable", `Is pair ki free feed ${Math.round(tickAge / 60)} minute delayed hai — entry/SL/TP purani price par banein ge, is liye plan nahi diya ja raha. Gold/silver ki Yahoo feed hamesha aisi rehti hai; BTC ya forex pair dekho.`);
  if (args.newsBlock) return noTrade("news_blackout", args.newsBlock);

  const closed = candles.slice(0, closedCount);
  const ind = computeIndicators(closed);
  const i = closedCount - 1;
  const cur = closed[i];
  if (!cur) return noTrade("structure_unclear", "Candle nahi mili.");
  const ex = exhaustionAt(closed, ind, i, adxSeries(closed));
  if (!ex) return noTrade("structure_unclear", "Indicators tayyar nahi hue.");
  const candleTime = new Date(cur.t).toISOString();
  if (ex.atrPct < SIGNAL_RULES.minAtrPct)
    return noTrade("low_volatility", "Volatility mari hui hai — SL/TP dono spread mein phans jayenge. Trade mat lo.", candleTime);
  const direction = ex.score >= SIGNAL_RULES.minScore && ex.direction
    && (ex.direction === "BUY" ? ex.sell === 0 : ex.buy === 0) ? ex.direction : null;
  if (!direction)
    return noTrade("structure_unclear",
      `Is ${interval.replace("h", "H")} candle par koi saaf setup nahi (stretch ${ex.score}/5). Forex mein zabardasti ka plan sab se mehnga parta hai — agli candle dekho.`, candleTime);

  const atr = atrSeries(closed, 14)[i] ?? ex.atr;
  const forming = candles[closedCount];
  const entry = forming?.o ?? cur.c;
  const recent = closed.slice(Math.max(0, i - 4), i + 1);
  const swing = direction === "BUY" ? Math.min(...recent.map((c) => c.l)) : Math.max(...recent.map((c) => c.h));
  const rawSl = Math.abs(entry - swing) + 0.25 * atr;
  const slDist = Math.min(2 * atr, Math.max(0.7 * atr, rawSl));
  const levels = nearestLevels(closed, i, entry);
  const levelAhead = direction === "BUY" ? levels.resistance : levels.supports[0] ?? levels.support;
  const warnings = args.newsWarning ? [args.newsWarning] : [];
  const slPipsNow = slDist / pipSize(symbol);
  if (isForex(symbol) && symbol !== "DXY" && slPipsNow < 6 && symbol !== "XAU/USD" && symbol !== "XAG/USD")
    warnings.push(`SL sirf ${slPipsNow.toFixed(1)} pips ka hai — aam broker ka spread is ka bara hissa kha jayega, aur backtest mein is timeframe par spread ke baad result minus tha. Bara timeframe zyada behtar hai; lena hai to size bohat chhota rakho.`);
  if (symbol === "XAU/USD" && slDist < 4)
    warnings.push(`Gold ka SL sirf $${slDist.toFixed(2)} ka hai — gold ka spread aam tor par 20-35 cents hota hai aur news par is se kahin zyada. Is size par spread hi trade ka faisla karega.`);
  if (levelAhead != null && Math.abs(levelAhead - entry) < slDist)
    warnings.push(`TP1 se pehle ${direction === "BUY" ? "resistance" : "support"} hai (${levelAhead.toFixed(priceDecimals(symbol))}) — wahan price ruk sakti hai, TP1 par aadha profit pakka kar lo.`);

  return {
    interval, state: "SIGNAL", reasonCode: null, reason: null, warnings, candleTime,
    backtestNote: FOREX_BACKTEST_NOTES[interval],
    plan: makePlan({
      symbol, direction, entry, atr, slDist,
      entryNote: forming ? "Chalti candle ka open — abhi price is ke qareeb na ho to chase mat karo." : "Aakhri band candle ka close.",
      slBasis: `5-candle swing (${swing.toFixed(priceDecimals(symbol))}) ke paar + 0.25 ATR buffer${rawSl !== slDist ? ", 0.7–2 ATR ke andar rakha gaya" : ""}`,
      tpBasis: "TP1 = 1R, TP2 = 2R (R = SL ka faasla). TP1 par aadha band karo, baqi TP2 ke liye chhoro.",
      invalidationReason: direction === "BUY"
        ? "Price swing low ke neeche band ho jaye to exhaustion ka khayal ghalat sabit ho gaya — bahar niklo, average mat karo."
        : "Price swing high ke upar band ho jaye to exhaustion ka khayal ghalat sabit ho gaya — bahar niklo, average mat karo.",
      strength: ex.score >= 4 ? "mazboot" : "medium",
      score: ex.score,
    }),
  };
}


/**
 * POC proxy (chart ka Buyers & Sellers Profile, rows 72): free forex feed
 * mein real volume nahi milta, is liye ye price-based proxy hai — available
 * band candles (feed depth ~320, chart lookback 600 yahan mumkin nahi) ke
 * closes ko 72 price rows mein baant kar sab se zyada touch hone wale level
 * ka center. Real volume profile NAHI hai; UI mein proxy likha jata hai.
 */
function pocProxy(candles: Candle[], closedCount: number): number | null {
  const closed = candles.slice(Math.max(0, closedCount - 600), closedCount);
  if (closed.length < 60) return null;
  let min = Infinity;
  let max = -Infinity;
  for (const cd of closed) {
    if (cd.c < min) min = cd.c;
    if (cd.c > max) max = cd.c;
  }
  if (!(max > min)) return null;
  const rows = 72;
  const counts = new Array<number>(rows).fill(0);
  const width = (max - min) / rows;
  for (const cd of closed) {
    const idx = Math.min(rows - 1, Math.floor((cd.c - min) / width));
    counts[idx] = (counts[idx] ?? 0) + 1;
  }
  let best = 0;
  for (let r = 1; r < rows; r++) if ((counts[r] ?? 0) > (counts[best] ?? 0)) best = r;
  return min + (best + 0.5) * width;
}

type Analysis = {
  candles: Candle[];
  closedCount: number;
  scanner: SignalVerdict | null; // v1 checklist, display only — never decides
  signalIndex: number; // last closed candle
  ind: Indicators;
  adx: (number | null)[];
  provisional: Exhaustion | null; // forming candle, NOT a signal
  levels: ReturnType<typeof nearestLevels>;
  zones: { demand: Zone[]; supply: Zone[] };
  priceZone: "demand" | "supply" | "none";
  rsiNow: number | null;
  trendLabel: "UP" | "DOWN" | "SIDEWAYS";
  poc: number | null;
};

function analyze(candles: Candle[], intervalSec: number, nowMs: number, htfs: HtfSeries[]): Analysis {
  let closedCount = 0;
  for (const cd of candles) {
    if (cd.t + intervalSec * 1000 <= nowMs) closedCount++;
    else break;
  }
  if (closedCount < 60) throw new Error("Analysis ke liye candles kam hain. Dobara try karo.");
  const closed = candles.slice(0, closedCount);
  const ind = computeIndicators(closed);
  const adx = adxSeries(closed);
  const signalIndex = closedCount - 1;

  // Provisional read on the forming candle. Indicators are recomputed with
  // the forming candle included, and the result is only ever shown as
  // TAYYAR RAHO — a forming candle can still close anywhere.
  let provisional: Exhaustion | null = null;
  if (candles[closedCount]) {
    const withForming = candles.slice(0, closedCount + 1);
    provisional = exhaustionAt(withForming, computeIndicators(withForming), closedCount, adxSeries(withForming));
  }

  const last = candles[signalIndex];
  const levels = nearestLevels(candles, signalIndex, last?.c ?? 0);
  const zoneInfo = sdZones(candles, signalIndex, last?.c ?? 0);
  const ef = ind.emaFast[signalIndex];
  const es = ind.emaSlow[signalIndex];
  const et = ind.emaTrend[signalIndex];
  return {
    candles, closedCount, ind, adx, provisional,
    scanner: signalAt(candles, ind, signalIndex, intervalSec, htfs),
    signalIndex, levels,
    zones: { demand: zoneInfo.demand, supply: zoneInfo.supply },
    priceZone: zoneInfo.priceZone,
    rsiNow: ind.rsi[signalIndex] ?? null,
    trendLabel: ef != null && es != null && et != null && last
      ? ef > es && last.c > et ? "UP" : ef < es && last.c < et ? "DOWN" : "SIDEWAYS"
      : "SIDEWAYS",
    poc: pocProxy(candles, closedCount),
  };
}

// ---------------------------------------------------------------------------
// Timing. The v1 bot handed out a signal whose entry candle had already
// opened, sometimes minutes earlier. v2 never does that:
//
//   Generate (any time mid-candle)  -> chalti candle se direction aur
//     darja. THEEK ya MAZBOOT ho to ye TAYYAR RAHO hai, confirmAt (is
//     candle ka close), entryAt (agli candle ka open, wohi lamha) aur
//     prepSeconds ke saath. KAMZOR par countdown nahi jata — countdown
//     khud ek dawat hai — aur client us par confirm bhi schedule nahi
//     karta.
//   One scheduled confirm fetch at confirmAt, triggered by that Generate
//     and nothing else — there is no auto-refresh loop. Confirm kabhi
//     khaali nahi aata: band candle par darja dobara nikalta hai, chahe
//     direction wahi rahay ya badal jaye, aur screen kehti hai ke kya
//     badla. Cancel sirf tab hai jab beech mein koi rukawat aa jaye
//     (news, rollover, data).
//
// A candle-close confirmation inherently lands at the entry open, so the
// preparation time comes from the pre-alert and the confirmation is an
// instant yes/no. The API says how late the confirmation is and whether
// the entry is still worth taking, instead of pretending otherwise.
// ---------------------------------------------------------------------------

type BinaryState = {
  state: "PRE_ALERT" | "CONFIRMED" | "CANCELLED" | "NO_TRADE" | "CONFIRM_PENDING";
  direction: "BUY" | "SELL" | null;
  tier: Tier | null;
  tierStats: { winPct: number; n: number; scope: string } | null;
  setupKind: "candidate" | "near" | "ml_only" | null;
  rank: number | null;
  infoOnly: boolean;
  mtg: { winPct: number; n: number } | null;
  strength: "kamzor" | "medium" | "mazboot" | null;
  score: number;
  probability: number | null;
  decisionSource: "rules" | "ml";
  reasonCode: NoTradeCode | null;
  reason: string | null;
  warnings: string[];
  checks: ExhaustionCheck[];
  htfAgree: number;
  htfTotal: number;
  candleTime: string | null; // candle the decision is about
  confirmAt: string | null;
  entryAt: string | null;
  entryPrice: number | null; // next open when known, else null
  prepSeconds: number | null;
  prepTooShort: boolean;
  lateBySeconds: number | null;
  stillTradeable: boolean | null;
  confirmRetryAfterMs: number | null;
  whatWouldConfirm: string[];
  whatWouldCancel: string[];
  headline: string;
};

function decisionToState(d: BinaryDecision, extra: Partial<BinaryState>): BinaryState {
  return {
    state: "NO_TRADE", direction: d.direction, strength: d.strength, score: d.score,
    tier: d.tier, tierStats: d.tierStats, setupKind: d.setupKind, rank: d.rank,
    infoOnly: d.infoOnly, mtg: d.mtg,
    probability: d.probability, decisionSource: d.decisionSource,
    reasonCode: d.reasonCode, reason: d.reason, warnings: d.warnings,
    checks: d.checks, htfAgree: d.htfAgree, htfTotal: d.htfTotal,
    candleTime: null, confirmAt: null, entryAt: null, entryPrice: null,
    prepSeconds: null, prepTooShort: false, lateBySeconds: null,
    stillTradeable: null, confirmRetryAfterMs: null,
    whatWouldConfirm: [], whatWouldCancel: [], headline: "",
    ...extra,
  };
}

function confirmConditions(ex: Exhaustion, model: MlAssessment): { confirm: string[]; cancel: string[] } {
  const confirm: string[] = [];
  const cancel: string[] = [];
  const a = model.status === "assessed" ? model : null;
  if (a?.kind === "candidate") {
    confirm.push(a.gate === "mean_reversion"
      ? "Candle Bollinger band se bahar hi band ho aur RSI extreme par rahe — setup band hone tak qaim rahe."
      : "Candle isi stretch ke saath band ho jaye — thakan band hone tak qaim rahe.");
  } else {
    confirm.push("Candle band hone par stretch barh jaye, ya price Bollinger band se bahar RSI extreme ke saath band ho.");
    for (const c of ex.checks) {
      if (c.points === 0 && c.key === "rsi") confirm.push("RSI 35 ke neeche ya 65 ke upar band ho.");
      if (c.points === 0 && c.key === "body") confirm.push("Candle ki body ATR ke 0.8 guna se bari band ho.");
      if (c.points === 0 && c.key === "ema50") confirm.push("Price EMA50 se 2.5 ATR door band ho.");
    }
  }
  // Darja band candle par dobara nikalta hai, is liye pre-alert us ka waada
  // nahi kar sakta. Chalti candle par setup band candle se kam milta hai
  // (5m ke pehle minute mein gate 5.9% tha, band honay par 8.4%), to darja
  // upar bhi ja sakta hai aur neeche bhi.
  confirm.push("Band candle par darja THEEK ya MAZBOOT rahe — ye aakhri check candle band hone par hi hota hai.");
  cancel.push("Candle wapas beech mein band ho jaye aur darja KAMZOR ho jaye — phir bot saaf kahay ga ke ye trade chhor do.");
  cancel.push("Entry ke waqt koi high-impact news aa jaye (blackout).");
  return { confirm, cancel };
}

// ---------------------------------------------------------------------------
// ECONOMIC NEWS — calendar, blackout, and a signal for BOTH the news candle
// and the candle after it, binary and forex together.
//
// Feeds, verified from this machine on Sat 19 Dec 2026:
//   * Primary: ShowMyTrades public calendar (free, no key, documented for
//     exactly this news-filter use). It carries actual, filled in minutes
//     after a release, and its window starts 6 hours in the past.
//   * Fallback: faireconomy Forex Factory thisweek JSON. It works, but it
//     has NO actual field at all (checked: 131 events, keys are title,
//     country, date, impact, forecast, previous), so on the fallback the
//     after-news signal can only read the candle, and it says so.
//   * If both die, the API returns an explicit unavailable state. News is
//     never fabricated, and a dead calendar never silently means "safe".
//
// Honesty rules built into the logic:
//   * Before a release the market has already priced the forecast, so the
//     news-candle signal is an estimate from expectation + drift, labelled
//     kamzor and high-risk. It is never called confirmed.
//   * The replay in backtest/news-candle-replay.mjs measured what actually
//     happens: the 1m candle after a high-impact spike FADED the spike
//     56.5% of the time (n=138; strong-body spikes faded 59.7%, n=72),
//     while the next 5m candle followed the surprise direction 54.4%
//     (n=929). So the after-news 1m and 5m directions can legitimately
//     disagree, and the fields explain why instead of hiding it.
//   * Blackout: the backtest could not prove a win% gain (exhaustion
//     signals inside -10/+15 min of high news were 57.5% on 1m n=158 and
//     53.1% on 5m n=556 — small samples, and Yahoo opens are not the price
//     a binary broker gives you in a spike). The first 5 minutes after a
//     high-impact release moved ~2.7x a normal candle, so the normal panel
//     blocks high-impact entries from 10 min before to 10 min after for
//     spread, slippage and payout-cut reasons. Medium is a warning only.
// ---------------------------------------------------------------------------

const PAIR_CURRENCIES: Record<string, string[]> = {
  "BTC-USD": ["USD"], "ETH-USD": ["USD"], "SOL-USD": ["USD"],
  "XAU/USD": ["USD"], "XAG/USD": ["USD"], DXY: ["USD"],
  "EUR/USD": ["EUR", "USD"], "GBP/USD": ["GBP", "USD"], "EUR/JPY": ["EUR", "JPY"],
  "GBP/JPY": ["GBP", "JPY"], "USD/JPY": ["USD", "JPY"], "CAD/JPY": ["CAD", "JPY"],
  "AUD/USD": ["AUD", "USD"], "USD/CAD": ["USD", "CAD"], "NZD/USD": ["NZD", "USD"],
  "EUR/GBP": ["EUR", "GBP"], "USD/CHF": ["USD", "CHF"], "EUR/CHF": ["EUR", "CHF"],
  "AUD/JPY": ["AUD", "JPY"], "CHF/JPY": ["CHF", "JPY"], "GBP/AUD": ["GBP", "AUD"],
};

// Azan ki hidayat 22 Dec 2026: Gold aur BTC har news event par dikhein,
// sirf USD par nahi. USD news par in ka asar seedha hai (dollar mazboot =
// gold/BTC neeche); baqi currencies par asar ghair-seedha hai (USD aur
// risk mood ke zariye), aur newsPairSignals wahan bias sirf drift/trend
// par rakhta hai, forecast par nahi — scenario mein ye saaf likha jata hai.
const NEWS_IMPACT_ASSETS: SymbolId[] = ["XAU/USD", "BTC-USD"];
const MAIN_NEWS_PAIRS: Record<string, SymbolId[]> = {
  USD: ["XAU/USD", "BTC-USD", "EUR/USD", "GBP/USD", "USD/JPY"],
  EUR: ["EUR/USD", "EUR/JPY", "EUR/GBP", "XAU/USD", "BTC-USD"],
  GBP: ["GBP/USD", "GBP/JPY", "EUR/GBP", "XAU/USD", "BTC-USD"],
  JPY: ["USD/JPY", "GBP/JPY", "EUR/JPY", "XAU/USD", "BTC-USD"],
  CAD: ["USD/CAD", "CAD/JPY", "XAU/USD", "BTC-USD"],
  AUD: ["AUD/USD", "AUD/JPY", "GBP/AUD", "XAU/USD", "BTC-USD"],
  NZD: ["NZD/USD", "XAU/USD", "BTC-USD"],
  CHF: ["USD/CHF", "EUR/CHF", "CHF/JPY", "XAU/USD", "BTC-USD"],
  CNY: ["XAU/USD", "BTC-USD"],
};

type NewsEvent = {
  id: string;
  title: string;
  currency: string;
  impact: "high" | "medium" | "low";
  timeMs: number;
  forecast: string;
  previous: string;
  actual: string; // "" until released (or always, on the fallback feed)
};

type CalendarResult = {
  available: boolean;
  source: string | null;
  hasActuals: boolean;
  fetchedAt: number;
  events: NewsEvent[];
  error: string | null;
};

let calendarCache: CalendarResult | null = null;

async function fetchCalendar(force = false): Promise<CalendarResult> {
  const now = Date.now();
  if (!force && calendarCache && now - calendarCache.fetchedAt < 4 * 60 * 1000) return calendarCache;
  // Primary: ShowMyTrades. Their docs ask for one request per 15 minutes per
  // robot; the 4-minute cache plus forced refresh only around a release
  // stays well inside their stated 600/min limit.
  try {
    const res = await fetch(
      "https://showmytrades.com/api/public/calendar/v1?impact=high,medium,low&days=7",
      { headers: { accept: "application/json" }, signal: AbortSignal.timeout(8000) },
    );
    if (res.ok) {
      const raw = (await res.json()) as { events?: Array<Record<string, unknown>> };
      const events: NewsEvent[] = (raw.events ?? []).flatMap((e) => {
        const impact = String(e.impact ?? "");
        if (impact !== "high" && impact !== "medium" && impact !== "low") return [];
        const timeMs = Date.parse(String(e.time ?? ""));
        if (!Number.isFinite(timeMs)) return [];
        return [{
          id: String(e.id ?? `${e.currency}-${e.time}-${e.title}`),
          title: String(e.title ?? ""),
          currency: String(e.currency ?? ""),
          impact, timeMs,
          forecast: String(e.forecast ?? ""),
          previous: String(e.previous ?? ""),
          actual: String(e.actual ?? ""),
        }];
      });
      calendarCache = { available: true, source: "ShowMyTrades economic calendar", hasActuals: true, fetchedAt: now, events, error: null };
      return calendarCache;
    }
  } catch { /* fall through to the fallback feed */ }
  try {
    const res = await fetch("https://nfs.faireconomy.media/ff_calendar_thisweek.json", {
      headers: { accept: "application/json", "user-agent": "Mozilla/5.0" },
      signal: AbortSignal.timeout(8000),
    });
    if (res.ok) {
      const raw = (await res.json()) as Array<Record<string, unknown>>;
      const events: NewsEvent[] = (Array.isArray(raw) ? raw : []).flatMap((e) => {
        const imp = String(e.impact ?? "").toLowerCase();
        if (imp !== "high" && imp !== "medium" && imp !== "low") return [];
        const timeMs = Date.parse(String(e.date ?? ""));
        if (!Number.isFinite(timeMs)) return [];
        return [{
          id: `ff-${e.country}-${e.date}-${e.title}`,
          title: String(e.title ?? ""), currency: String(e.country ?? ""),
          impact: imp, timeMs,
          forecast: String(e.forecast ?? ""), previous: String(e.previous ?? ""), actual: "",
        }];
      });
      calendarCache = { available: true, source: "Forex Factory (faireconomy) — actual nahi milta is feed mein", hasActuals: false, fetchedAt: now, events, error: null };
      return calendarCache;
    }
  } catch { /* both feeds down */ }
  return {
    available: false, source: null, hasActuals: false, fetchedAt: now, events: [],
    error: "News calendar abhi nahi mil raha (dono free feeds jawab nahi de raheen). News ke waqt ka andaza mat lagao — signal lene se pehle khud calendar dekh lo.",
  };
}

/** "21.5K" -> 21500, "-0.4%" -> -0.4, "$70.5B" -> 7.05e10, "5-0-4"/"" -> null. */
function parseNewsValue(s: string): number | null {
  const m = String(s ?? "").trim().replace(/^[<$]/, "").match(/^(-?\d+(?:\.\d+)?)\s*([KMBT%])?$/i);
  if (!m) return null;
  const n = Number(m[1]);
  if (!Number.isFinite(n)) return null;
  const mult = { K: 1e3, M: 1e6, B: 1e9, T: 1e12, "%": 1 }[(m[2] ?? "%").toUpperCase()] ?? 1;
  return n * mult;
}

type EventRule = { kind: string; inverted: boolean; known: boolean; note: string };

/** Small explicit rule table. Unknown titles stay unknown — no guessing. */
function eventRule(title: string): EventRule {
  const t = title.toLowerCase();
  if (/speech|press conference|testimony|minutes|statement|summit|meeting|report\b/.test(t) && !/rate|decision/.test(t))
    return { kind: "speech", inverted: false, known: false, note: "Ye taqreer/press conference hai — number nahi aata, lafzon se market hilti hai. Direction ka andaza sab se kamzor hota hai." };
  if (/unemployment rate|jobless claims|unemployment claims|continuing claims|claimant/.test(t))
    return { kind: "unemployment", inverted: true, known: true, note: "Berozgari zyada aana currency ke liye BURA hai — ye ulta chalta hai." };
  if (/interest rate|policy rate|bank rate|refinancing|deposit facility|federal funds|cash rate|official cash|ocr|rate decision|monetary policy/.test(t))
    return { kind: "rate", inverted: false, known: true, note: "Rate faisla: umeed se zyada sakht (hike ya kam cut) currency ko mazboot karta hai, lekin saath wali press conference aksar move palat deti hai." };
  if (/cpi|ppi|pce|inflation|price index/.test(t))
    return { kind: "inflation", inverted: false, known: true, note: "Mehengai zyada aaye to rate cut door jata hai, currency aam tor par mazboot hoti hai." };
  if (/payroll|employment|jobs|adp|earnings|wage/.test(t))
    return { kind: "jobs", inverted: false, known: true, note: "Rozgar mazboot = economy mazboot = currency upar." };
  if (/gdp|retail|pmi|ism|industrial|manufacturing|services|confidence|sentiment|housing|building|durable|orders|sales|production|trade balance|current account|consumer/.test(t))
    return { kind: "growth", inverted: false, known: true, note: "Number umeed se behtar = currency mazboot, kamzor = currency neeche." };
  if (/auction|bill|bond|note/.test(t))
    return { kind: "auction", inverted: false, known: false, note: "Bond auction hai — forex par asar aam tor par chhota aur ghair-yaqeeni hota hai." };
  if (/crude|oil|inventor|gas storage/.test(t))
    return { kind: "inventory", inverted: false, known: false, note: "Tel/gas ka stock hai — CAD ke ilawa pairs par asar ghair-yaqeeni hai." };
  return { kind: "unknown", inverted: false, known: false, note: "Is event ka direction rule bot ke table mein nahi hai — bot andaza nahi lagayega, sirf candle aur trend par baat karega." };
}

/** Pair direction when `currency` strengthens. Gold/silver/crypto fall when
 * the dollar strengthens; DXY is the dollar. */
function pairDirForCurrency(symbol: string, currency: string): 1 | -1 | 0 {
  if (symbol === "DXY") return currency === "USD" ? 1 : 0;
  if (symbol.includes("-USD")) return currency === "USD" ? -1 : 0;
  const [base, quote] = symbol.split("/");
  if (currency === base) return 1;
  if (currency === quote) return -1;
  return 0;
}

const dirWord = (d: number) => (d > 0 ? "UPAR" : "NEECHE");
const toDir = (d: number): "BUY" | "SELL" => (d > 0 ? "BUY" : "SELL");

function newsCheckForPair(calendar: CalendarResult, symbol: SymbolId, entryMs: number): {
  block: string | null; warning: string | null;
  event: NewsEvent | null;
} {
  if (!calendar.available)
    return { block: null, warning: "News calendar abhi nahi mil raha — bot news blackout check nahi kar saka. Khud dekh lo ke koi bari news qareeb to nahi.", event: null };
  const currencies = PAIR_CURRENCIES[symbol] ?? [];
  let warning: string | null = null;
  for (const e of calendar.events) {
    if (!currencies.includes(e.currency) || e.impact === "low") continue;
    const mins = (entryMs - e.timeMs) / 60000; // + = entry after the event
    if (mins < -SIGNAL_RULES.newsBlackoutBeforeMin || mins > SIGNAL_RULES.newsBlackoutAfterMin) continue;
    const when = mins < 0 ? `${Math.abs(Math.round(mins))} minute mein aane wali hai` : `${Math.round(mins)} minute pehle aa chuki hai`;
    if (e.impact === "high")
      return {
        block: `NEWS — TRADE MAT LO. ${e.currency} ${e.title} ${when}. Aisi news ke pehle 5 minute mein candle aam se takreeban 2.7 guna bari hoti hai, broker ka spread khul jata hai aur payout gir jata hai. News panel mein is event ka alag signal hai, wahan risk jaan boojh kar liya jata hai.`,
        warning: null, event: e,
      };
    warning = `Medium news qareeb hai: ${e.currency} ${e.title} (${when}). Size chhota rakho.`;
  }
  return { block: null, warning, event: null };
}

type NewsConfidence = { level: "kamzor" | "medium" | "mazboot"; score: number; reasons: string[] };

type NewsBinaryLeg = {
  direction: "BUY" | "SELL";
  entryAt: string;
  confidence: NewsConfidence;
  note: string;
};

type NewsPairSignals = {
  symbol: string;
  scenario: string;
  expectedMovePips: number | null;
  expectedMoveNote: string;
  newsCandle: {
    binary1m: NewsBinaryLeg;
    binary5m: NewsBinaryLeg;
    forex: ForexPlan | null;
    riskFlag: string;
  };
  nextCandle: {
    available: boolean;
    reason: string | null;
    surprise: { actual: string; forecast: string; size: "koi nahi" | "chhota" | "saaf" | "bara" | "actual abhi nahi aaya"; directionNote: string } | null;
    firstCandle: { bodyRatio: number; bothWickRatio: number; direction: "BUY" | "SELL" | "doji" } | null;
    binary1m: NewsBinaryLeg | null;
    binary5m: NewsBinaryLeg | null;
    forex: ForexPlan | null;
  };
};

/** Surprise size, documented and deliberately simple: percent events use
 * percentage points (0.1 = chhota, 0.2+ = saaf, 0.4+ = bara); everything
 * else uses the miss relative to the bigger of |forecast| and |previous|
 * (10% = chhota, 25%+ = saaf, 60%+ = bara). */
function surpriseOf(e: NewsEvent): { diff: number; size: "koi nahi" | "chhota" | "saaf" | "bara" } | null {
  const a = parseNewsValue(e.actual);
  const f = parseNewsValue(e.forecast);
  if (a == null || f == null) return null;
  const diff = a - f;
  if (diff === 0) return { diff, size: "koi nahi" };
  const isPct = e.actual.includes("%") || e.forecast.includes("%");
  const x = isPct ? Math.abs(diff) : Math.abs(diff) / Math.max(Math.abs(f), Math.abs(parseNewsValue(e.previous) ?? 0), 1e-9);
  const size = isPct
    ? x >= 0.4 ? "bara" : x >= 0.2 ? "saaf" : "chhota"
    : x >= 0.6 ? "bara" : x >= 0.25 ? "saaf" : "chhota";
  return { diff, size };
}


type CandleCache = Map<string, Promise<Candle[]>>;

function cachedCandles(cache: CandleCache, symbol: SymbolId, interval: "1m" | "5m" | "15m" | "60m"): Promise<Candle[]> {
  const key = `${symbol}|${interval}`;
  let p = cache.get(key);
  if (!p) { p = fetchCandlesFor(symbol, interval); cache.set(key, p); }
  return p;
}

/**
 * Both signals for one event and one pair: the news candle itself (ready
 * before the release, honestly an estimate) and the candle after it (the
 * stronger of the two). Nothing is held back; weak ones are labelled weak.
 */
async function newsPairSignals(
  e: NewsEvent, symbol: SymbolId, nowMs: number, cache: CandleCache,
  provided?: { c1: Candle[]; c15: Candle[] }, // backtest fixture replay only
): Promise<NewsPairSignals> {
  const rule = eventRule(e.title);
  const rawPairDir = pairDirForCurrency(symbol, e.currency);
  // Gold/BTC par ghair-USD news ka asar seedha nahi hota. Wahan pairDir
  // 0 hai: forecast se bias banana jhoot hoga, is liye bias sirf drift
  // aur trend se banta hai aur confidence kamzor/medium se oopar nahi jata.
  const indirect = rawPairDir === 0;
  const pairDir = rawPairDir || 1;
  const [c1, c15] = provided ? [provided.c1, provided.c15] : await Promise.all([
    cachedCandles(cache, symbol, "1m").catch(() => [] as Candle[]),
    cachedCandles(cache, symbol, "15m").catch(() => [] as Candle[]),
  ]);
  const closed15 = c15.filter((c) => c.t + 900000 <= Math.max(nowMs, e.timeMs));
  const atr15 = closed15.length > 20
    ? (atrSeries(closed15, 14)[closed15.length - 1] ?? null) : null;
  const lastPrice = c1[c1.length - 1]?.c ?? c15[c15.length - 1]?.c ?? null;
  const pip = pipSize(symbol);
  // Replay: the first 5 minutes after high news moved ~2.7x a normal 5m
  // candle; a 15m ATR is roughly that spike. Labelled andaza, not a forecast.
  const expectedMovePips = atr15 ? Math.round(((e.impact === "high" ? 1.2 : 0.7) * atr15 / pip) * 10) / 10 : null;

  const assetName = symbol === "XAU/USD" ? "Gold (XAU/USD)" : symbol === "BTC-USD" ? "BTC" : symbol;
  const scenario = indirect
    ? `${assetName} par ${e.currency} news ka asar seedha nahi hai — ye dollar aur risk mood ke zariye aata hai, is liye ye sirf bias hai, yaqeeni direction nahi. ${e.currency} mazboot hua to dollar par dabao se ${assetName} aksar UPAR jata hai, ${e.currency} kamzor hua to ulta — lekin ye talluq har dafa nahi chalta. Is liye yahan bias sirf price ki drift aur trend par hai, aur asli faisla agli candle par hoga.`
    : rule.known
    ? `Agar actual forecast (${e.forecast || "—"}) se ${rule.inverted ? "KAM" : "ZYADA"} aaya to ${e.currency} mazboot, ${symbol} ${dirWord(pairDir)}; ulta aaya to ${symbol} ${dirWord(-pairDir)}. ${rule.note} Yaad rakho: forecast market pehle hi price mein daal chuki hai, move sirf surprise se aata hai.`
    : `${rule.note} Is liye pehle se direction ka waada nahi hai — news candle ka signal sirf trend aur drift par hai, aur asli faisla agli candle par hoga.`;

  // --- News candle bias: expectation, then drift into the event, then trend
  const f = parseNewsValue(e.forecast);
  const p = parseNewsValue(e.previous);
  const reasons: string[] = [];
  let bias = 0;
  let score = 0;
  if (!indirect && rule.known && f != null && p != null && f !== p) {
    const curUp = rule.inverted ? f < p : f > p;
    bias = pairDir * (curUp ? 1 : -1);
    score += 2;
    reasons.push(`Forecast (${e.forecast}) previous (${e.previous}) se ${f > p ? "upar" : "neeche"} hai — market ${e.currency} ke ${curUp ? "mazboot" : "kamzor"} hone ki umeed kar rahi hai.`);
  }
  const before = c1.filter((c) => c.t < e.timeMs);
  const ref = before[before.length - 1] ?? c1[c1.length - 1];
  const hourAgo = before.find((c) => ref && c.t >= ref.t - 3600000);
  const drift = ref && hourAgo && atr15 ? (ref.c - hourAgo.c) / atr15 : 0;
  if (Math.abs(drift) >= 0.3) {
    const driftDir = Math.sign(drift);
    if (!bias) { bias = driftDir; reasons.push("Forecast se bias nahi bana, is liye pichle ghante ki drift li gayi hai."); }
    else if (driftDir === bias) { score += 1; reasons.push("Price pichle ghante se usi taraf ja rahi hai (positioning usi taraf hai)."); }
    else { score -= 1; reasons.push("Price pichle ghante se ulti taraf gayi hai — umeed aur drift takra rahe hain, is liye confidence aur kam hai."); }
  }
  if (closed15.length > 55) {
    const ind15 = computeIndicators(closed15);
    const j = closed15.length - 1;
    const ef = ind15.emaFast[j]; const es = ind15.emaSlow[j]; const et = ind15.emaTrend[j];
    const cur = closed15[j];
    const trend = ef != null && es != null && et != null && cur
      ? ef > es && cur.c > et ? 1 : ef < es && cur.c < et ? -1 : 0 : 0;
    if (trend && !bias) { bias = trend; reasons.push("Sirf 15m trend hi mila hai bias ke liye."); }
    else if (trend === bias) score += 1;
  }
  if (!bias) { bias = 1; reasons.push("Koi saaf bias nahi mila — ye direction sirf is liye dikhai gayi hai ke signal chhupaya na jaye. Is par paisa lagana sikka uchhalna hai."); }
  reasons.push("Pichli dafa isi event par kya hua tha, is ka bharosay wala data free feed mein nahi hai — bot wo andaza nahi lagata.");
  if (indirect) reasons.push(`${assetName} par ye ghair-seedha asar hai, is liye confidence jaan boojh kar kam rakhi gayi hai.`);
  const preConfidence: NewsConfidence = { level: "kamzor", score: Math.max(1, Math.min(indirect ? 2 : 4, score + 1)), reasons };
  const news1mAt = Math.floor(e.timeMs / 60000) * 60000;
  const news5mAt = Math.floor(e.timeMs / 300000) * 300000;
  const preLeg = (entryMs: number, note: string): NewsBinaryLeg => ({
    direction: toDir(bias), entryAt: new Date(entryMs).toISOString(), confidence: preConfidence, note,
  });

  const result: NewsPairSignals = {
    symbol, scenario, expectedMovePips,
    expectedMoveNote: "Andaza hai, waada nahi: is pair ke 15m ATR se nikala gaya hai (high news ke pehle 5 minute aam candle se takreeban 2.7 guna bare nikle backtest mein).",
    newsCandle: {
      binary1m: preLeg(news1mAt, "News wali 1m candle. Ye andaza hai, confirmed signal NAHI — actual abhi aaya hi nahi."),
      binary5m: preLeg(news5mAt, "News wali 5m candle. Spike isi mein hoga, is liye ye 1m se bhi zyada ghair-yaqeeni hai."),
      forex: lastPrice != null && atr15 ? makePlan({
        symbol, direction: toDir(bias), entry: lastPrice, atr: atr15, slDist: 2 * atr15,
        entryNote: "Abhi ki price. News se pehle entry lena hai to release se pehle lo; spike ke beech mein broker wo price nahi dega jo screen par hai.",
        slBasis: "2x ATR(15m) — aam plan se jaan boojh kar chora, kyunki news ka pehla spike tang SL ko sahi direction mein bhi kha jata hai.",
        tpBasis: "TP1 = 1R, TP2 = 2R.",
        invalidationReason: "Spike SL ke paar band ho jaye to khayal khatam — dobara entry agli candle wale signal se lo, isi trade ko mat ghaseeto.",
        strength: "kamzor", score: preConfidence.score,
      }) : null,
      riskFlag: "News candle, sab se zyada risk, chhota size. Spread khulega, binary payout girega, aur pehla spike aksar palat jata hai.",
    },
    nextCandle: { available: false, reason: null, surprise: null, firstCandle: null, binary1m: null, binary5m: null, forex: null },
  };

  // --- The candle after: actual + first candle shape
  if (nowMs < news1mAt + 60000) {
    result.nextCandle.reason = "News wali 1m candle abhi band nahi hui. Band hote hi ye signal ban jayega — dono mein se yehi mazboot wala hai.";
    return result;
  }
  const first = c1.find((c) => c.t === news1mAt);
  if (!first) {
    result.nextCandle.reason = "Is pair ki news wali 1m candle feed mein nahi mili (market band thi, ya Yahoo ki 1m feed mein wo minute khaali hai). Candle ke baghair bot signal nahi banayega.";
    return result;
  }
  const range = first.h - first.l;
  const bodyRatio = range ? Math.abs(first.c - first.o) / range : 0;
  const bothWickRatio = range
    ? Math.min(first.h - Math.max(first.o, first.c), Math.min(first.o, first.c) - first.l) / range : 0;
  const firstDir = Math.sign(first.c - first.o);
  const sur = surpriseOf(e);
  const surpriseDir = !indirect && sur && sur.diff !== 0 && rule.known
    ? pairDir * ((rule.inverted ? sur.diff < 0 : sur.diff > 0) ? 1 : -1) : 0;
  const actualMissing = !e.actual;

  // 1m: a strong spike candle usually gives some back. 5m: the surprise
  // direction is the better bet. Both numbers are in the header comment.
  const r1: string[] = [];
  let d1: number;
  let s1 = 3;
  if (firstDir && bodyRatio >= 0.5) {
    d1 = -firstDir;
    s1 = bodyRatio >= 0.6 ? 6 : 5;
    r1.push(`News candle ki body range ka ${Math.round(bodyRatio * 100)}% thi — backtest mein aisi spike candle ke baad agli 1m candle takreeban 60% dafa kuch wapas aayi (chhota sample, n=72). Is liye 1m ulta hai.`);
  } else if (surpriseDir) {
    d1 = surpriseDir; s1 = 4;
    r1.push("News candle mein saaf spike nahi bana, is liye 1m bhi surprise ki taraf rakhi gayi hai — kamzor signal, chhorna behtar hai.");
  } else {
    d1 = firstDir ? -firstDir : bias; s1 = 2;
    r1.push("Na spike saaf tha, na surprise — kamzor signal, chhorna behtar hai.");
  }
  if (bothWickRatio >= 0.25) { s1 = Math.max(2, s1 - 2); r1.push("Candle ke dono taraf lambi wick hai: market dono taraf gaya aur kahin nahi ruka. Confidence kam kar di gayi hai."); }
  if (sur?.size === "koi nahi") { s1 = Math.max(2, s1 - 1); r1.push("Actual bilkul forecast jaisa aaya — koi surprise nahi, direction kamzor hai."); }
  if (["EUR/USD", "GBP/USD", "AUD/USD", "NZD/USD"].includes(symbol))
    r1.push("Is pair ki 1m feed close-only hai, is liye wick/body ka number asli shape nahi dikhata — gold ya JPY pair par ye signal zyada bharosay wala hai.");
  if (actualMissing) r1.push("Feed mein actual abhi nahi aaya (free feed minutes peeche rehti hai) — ye signal sirf candle par hai.");

  const r5: string[] = [];
  let d5: number;
  let s5 = 3;
  if (surpriseDir) {
    d5 = surpriseDir;
    s5 = sur?.size === "bara" ? 7 : sur?.size === "saaf" ? 6 : 4;
    r5.push(`Surprise ${sur?.size} hai (actual ${e.actual}, forecast ${e.forecast}). Backtest mein agli 5m candle surprise ki taraf 54.4% dafa gayi (n=929, high impact).`);
    if (firstDir === -surpriseDir) r5.push("Pehli candle surprise ke khilaf gayi thi — phir bhi 5m surprise par rakhi hai, kyunki backtest mein wahi behtar nikla.");
  } else if (sur?.size === "koi nahi") {
    d5 = firstDir ? -firstDir : bias; s5 = 2;
    r5.push("Koi surprise nahi, direction kamzor hai. Signal dikhaya gaya hai, chhupaya nahi — lekin is par size sab se chhota rakho ya chhor do.");
  } else {
    d5 = firstDir || bias; s5 = 3;
    r5.push(actualMissing
      ? "Actual abhi feed mein nahi aaya, is liye 5m pehli candle ki taraf hai. Actual aane par dobara check karo."
      : "Is event ka direction rule table mein nahi hai, is liye 5m candle par hai, number par nahi.");
  }
  if (indirect) {
    s1 = Math.min(s1, 4); s5 = Math.min(s5, 4);
    r1.push(`${assetName} par asar ghair-seedha hai, is liye confidence medium se oopar nahi rakhi gayi.`);
    r5.push(`${assetName} par asar ghair-seedha hai — ye bias hai, yaqeeni direction nahi.`);
  }
  const level = (s: number): NewsConfidence["level"] => (s >= 6 ? "mazboot" : s >= 4 ? "medium" : "kamzor");
  const entryPrice = c1[c1.length - 1]?.c ?? first.c;

  result.nextCandle = {
    available: true,
    reason: null,
    surprise: {
      actual: e.actual, forecast: e.forecast,
      size: actualMissing ? "actual abhi nahi aaya" : sur?.size ?? "chhota",
      directionNote: indirect
        ? `${assetName} par ${e.currency} surprise ka asar ghair-seedha hai, is liye direction sirf candle aur drift par hai — bias hai, yaqeen nahi.`
        : surpriseDir
        ? `${e.currency} ${sur && (rule.inverted ? sur.diff < 0 : sur.diff > 0) ? "mazboot" : "kamzor"} hua, is liye ${symbol} par surprise ${dirWord(surpriseDir)} hai.`
        : "Surprise se direction nahi bani (actual nahi aaya, forecast nahi tha, ya event rule table mein nahi hai).",
    },
    firstCandle: {
      bodyRatio: Math.round(bodyRatio * 100) / 100,
      bothWickRatio: Math.round(bothWickRatio * 100) / 100,
      direction: firstDir > 0 ? "BUY" : firstDir < 0 ? "SELL" : "doji",
    },
    binary1m: {
      direction: toDir(d1), entryAt: new Date(news1mAt + 60000).toISOString(),
      confidence: { level: level(s1), score: s1, reasons: r1 },
      note: "News ke BAAD wali 1m candle. Dono signals mein se ye mazboot wala hai, lekin entry candle guzar chuki ho to chase mat karo.",
    },
    binary5m: {
      direction: toDir(d5), entryAt: new Date(news5mAt + 300000).toISOString(),
      confidence: { level: level(s5), score: s5, reasons: r5 },
      note: d1 !== d5
        ? "5m 1m se ulti hai aur ye ghalti nahi hai: pehla spike wapas aata hai, lekin bare timeframe par surprise chalta hai."
        : "News ke baad wali 5m candle.",
    },
    forex: atr15 ? makePlan({
      symbol, direction: toDir(d5), entry: entryPrice, atr: atr15, slDist: 1.2 * atr15,
      entryNote: "Abhi ki price. Spike ke baad spread aam hone do — 2-3 minute rukna aksar sasta parta hai.",
      slBasis: "1.2x ATR(15m) — aam plan se chora, kyunki news ke baad bhi candles bari rehti hain.",
      tpBasis: "TP1 = 1R, TP2 = 2R. TP1 par aadha band karo.",
      invalidationReason: "Price news candle ke doosre kinare ke paar band ho jaye to surprise wala khayal khatam.",
      strength: level(s5), score: s5,
    }) : null,
  };
  return result;
}


const candleOut = z.object({
  t: z.number(),
  o: z.number(),
  h: z.number(),
  l: z.number(),
  c: z.number(),
});

const noTradeCodeOut = z.enum([
  "no_setup", "low_volatility", "news_blackout", "market_closed",
  "data_unreliable", "htf_against", "structure_unclear",
  "ml_filter", "session_excluded",
]);

const binaryOut = z.object({
  state: z.enum(["PRE_ALERT", "CONFIRMED", "CANCELLED", "NO_TRADE", "CONFIRM_PENDING"]),
  direction: z.enum(["BUY", "SELL"]).nullable(),
  tier: z.enum(["mazboot", "theek", "kamzor"]).nullable(),
  tierStats: z.object({ winPct: z.number(), n: z.number(), scope: z.string() }).nullable(),
  setupKind: z.enum(["candidate", "near", "ml_only"]).nullable(),
  rank: z.number().nullable(),
  infoOnly: z.boolean(),
  mtg: z.object({ winPct: z.number(), n: z.number() }).nullable(),
  strength: z.enum(["kamzor", "medium", "mazboot"]).nullable(),
  score: z.number(),
  probability: z.number().nullable(),
  decisionSource: z.enum(["rules", "ml"]),
  reasonCode: noTradeCodeOut.nullable(),
  reason: z.string().nullable(),
  warnings: z.array(z.string()),
  checks: z.array(z.object({
    key: z.enum(["rsi", "body", "ema50", "setup", "ml"]),
    label: z.string(),
    points: z.number(),
    side: z.enum(["BUY", "SELL"]).nullable(),
  })),
  htfAgree: z.number(),
  htfTotal: z.number(),
  candleTime: z.string().nullable(),
  confirmAt: z.string().nullable(),
  entryAt: z.string().nullable(),
  entryPrice: z.number().nullable(),
  prepSeconds: z.number().nullable(),
  prepTooShort: z.boolean(),
  lateBySeconds: z.number().nullable(),
  stillTradeable: z.boolean().nullable(),
  confirmRetryAfterMs: z.number().nullable(),
  whatWouldConfirm: z.array(z.string()),
  whatWouldCancel: z.array(z.string()),
  headline: z.string(),
});

const forexPlanOut = z.object({
  direction: z.enum(["BUY", "SELL"]),
  entry: z.number(),
  entryNote: z.string(),
  stopLoss: z.number(),
  takeProfit1: z.number(),
  takeProfit2: z.number(),
  invalidation: z.number(),
  invalidationReason: z.string(),
  atr: z.number(),
  rr1: z.number(),
  rr2: z.number(),
  slPips: z.number(),
  tp1Pips: z.number(),
  tp2Pips: z.number(),
  slBasis: z.string(),
  tpBasis: z.string(),
  pipSize: z.number(),
  standardLotUnits: z.number(),
  positionSizeNote: z.string(),
  strength: z.enum(["kamzor", "medium", "mazboot"]),
  score: z.number(),
});

const forexOut = z.object({
  interval: z.enum(TIMEFRAMES),
  state: z.enum(["SIGNAL", "NO_TRADE"]),
  reasonCode: noTradeCodeOut.nullable(),
  reason: z.string().nullable(),
  warnings: z.array(z.string()),
  candleTime: z.string().nullable(),
  plan: forexPlanOut.nullable(),
  backtestNote: z.string(),
});

const getSignalResponse = z.object({
  ok: z.literal(true),
  symbol: z.string(),
  kind: z.enum(["crypto", "forex"]),
  source: z.string(),
  priceDecimals: z.number(),
  stale: z.boolean(),
  interval: z.string(),
  intervalSec: z.number(),
  livePrice: z.number(),
  prevClose: z.number(),
  changePct: z.number(),
  asOf: z.string(),
  serverTime: z.string(),
  currentCandleEndsAt: z.string().nullable(),
  binary: binaryOut,
  forex: forexOut,
  // v1 strategy checklist. Display only: the backtest showed it does not
  // predict the next candle, so it no longer decides anything.
  scanner: z.object({
    direction: z.enum(["BUY", "SELL"]),
    strategies: z.array(z.string()),
    strategyCount: z.number(),
    checks: z.array(z.object({ label: z.string(), state: z.enum(["buy", "sell", "neutral"]) })),
    note: z.string(),
  }).nullable(),
  newsCalendar: z.object({
    available: z.boolean(),
    source: z.string().nullable(),
    error: z.string().nullable(),
  }),
  trend: z.enum(["UP", "DOWN", "SIDEWAYS"]),
  rsi: z.number().nullable(),
  poc: z.number().nullable(),
  support: z.number().nullable(),
  resistance: z.number().nullable(),
  supports: z.array(z.number()),
  resistances: z.array(z.number()),
  zones: z.object({
    demand: z.array(z.object({ top: z.number(), bottom: z.number() })),
    supply: z.array(z.object({ top: z.number(), bottom: z.number() })),
  }),
  priceZone: z.enum(["demand", "supply", "none"]),
  hasForming: z.boolean(),
  backtest: z.object({
    total: z.number(),
    wins: z.number(),
    losses: z.number(),
    ties: z.number(),
    winPct: z.number(),
    scope: z.string(),
    outOfSampleWinPct: z.number(),
    v1WinPct: z.number(),
    breakevenNote: z.string(),
  }),
  candles: z.array(candleOut),
  emaFast: z.array(z.number().nullable()),
  emaSlow: z.array(z.number().nullable()),
  log: z.array(
    z.object({
      id: z.number(),
      candleTime: z.string(),
      direction: z.enum(["BUY", "SELL"]),
      entryPrice: z.number(),
      confidence: z.number(),
      outcome: z.enum(["win", "loss", "pending"]),
    }),
  ),
  logStats: z.object({
    total: z.number(),
    wins: z.number(),
    losses: z.number(),
    pending: z.number(),
    winPct: z.number().nullable(),
    winPct7d: z.number().nullable(),
    n7d: z.number(),
    winPct30d: z.number().nullable(),
    n30d: z.number(),
    losingStreak: z.number(),
  }),
});

type GetSignalResponse = z.infer<typeof getSignalResponse>;

const newsConfidenceOut = z.object({
  level: z.enum(["kamzor", "medium", "mazboot"]),
  score: z.number(),
  reasons: z.array(z.string()),
});
const newsLegOut = z.object({
  direction: z.enum(["BUY", "SELL"]),
  entryAt: z.string(),
  confidence: newsConfidenceOut,
  note: z.string(),
});
const newsPairSignalsOut = z.object({
  symbol: z.string(),
  scenario: z.string(),
  expectedMovePips: z.number().nullable(),
  expectedMoveNote: z.string(),
  newsCandle: z.object({
    binary1m: newsLegOut,
    binary5m: newsLegOut,
    forex: forexPlanOut.nullable(),
    riskFlag: z.string(),
  }),
  nextCandle: z.object({
    available: z.boolean(),
    reason: z.string().nullable(),
    surprise: z.object({
      actual: z.string(),
      forecast: z.string(),
      size: z.enum(["koi nahi", "chhota", "saaf", "bara", "actual abhi nahi aaya"]),
      directionNote: z.string(),
    }).nullable(),
    firstCandle: z.object({
      bodyRatio: z.number(),
      bothWickRatio: z.number(),
      direction: z.enum(["BUY", "SELL", "doji"]),
    }).nullable(),
    binary1m: newsLegOut.nullable(),
    binary5m: newsLegOut.nullable(),
    forex: forexPlanOut.nullable(),
  }),
});
const newsEventOut = z.object({
  id: z.string(),
  title: z.string(),
  currency: z.string(),
  impact: z.enum(["high", "medium", "low"]),
  time: z.string(),
  secondsUntil: z.number(),
  forecast: z.string(),
  previous: z.string(),
  actual: z.string(),
  released: z.boolean(),
  ruleNote: z.string(),
  affectedPairs: z.array(z.string()),
  mainPairs: z.array(z.string()),
  blackoutNote: z.string(),
  signals: z.array(newsPairSignalsOut),
});


async function loadLog(symbol: string, interval: string) {
  const db = getDb();
  const rows = await db
    .select()
    .from(schema.signalLog)
    .where(and(eq(schema.signalLog.symbol, symbol), eq(schema.signalLog.interval, interval)))
    .orderBy(desc(schema.signalLog.candleTime))
    .limit(500);
  const decided = rows.filter((r) => r.outcome !== "pending");
  const wins = decided.filter((r) => r.outcome === "win").length;
  // Accuracy tracker: 7/30 din aur maujooda losing streak (pair+timeframe).
  const now = Date.now();
  const windowStats = (days: number) => {
    const inWin = decided.filter((r) => now - r.candleTime <= days * 86_400_000);
    return {
      winPct: inWin.length ? Math.round((inWin.filter((r) => r.outcome === "win").length / inWin.length) * 1000) / 10 : null,
      n: inWin.length,
    };
  };
  const w7 = windowStats(7), w30 = windowStats(30);
  let losingStreak = 0;
  for (const r of decided) { if (r.outcome === "loss") losingStreak++; else break; }
  return {
    log: rows.slice(0, 30).map((r) => ({
      id: r.id,
      candleTime: new Date(r.candleTime).toISOString(),
      direction: r.direction,
      entryPrice: r.entryPrice,
      confidence: r.confidence,
      outcome: r.outcome,
    })),
    logStats: {
      total: rows.length,
      wins,
      losses: decided.length - wins,
      pending: rows.length - decided.length,
      winPct: decided.length > 0 ? Math.round((wins / decided.length) * 1000) / 10 : null,
      winPct7d: w7.winPct, n7d: w7.n,
      winPct30d: w30.winPct, n30d: w30.n,
      losingStreak,
    },
  };
}


// ---------------------------------------------------------------------------
// Shared pair pipeline: ek pair ki live candles + HTF trend + scanner
// analysis. getSignal (ek pair) aur scanPair (saare pairs ka scan) dono
// yehi chalate hain, taake scan ka signal aur Generate Signal ka signal
// hamesha ek hi logic se banein — band candles par, no repaint.
// ---------------------------------------------------------------------------

function sourceLabel(symbol: SymbolId): string {
  if (symbol === "XAU/USD") return "Live XAUUSD spot";
  if (symbol === "XAG/USD") return "Live XAGUSD spot";
  if (symbol === "DXY") return "Yahoo Finance · DXY (DX-Y.NYB)";
  return isForex(symbol) ? "Yahoo Finance" : "Coinbase";
}

/**
 * Candles for any timeframe, from whichever source the pair lives on.
 *
 * Neither feed sells the whole list. Yahoo has no 10m, Coinbase has no 10m,
 * 30m or 4H, and Yahoo's own 4h boundaries move with US daylight saving
 * (00/04/08 UTC in winter, 23/03/07 in summer, gold on 05/09/13), so a
 * "candle band hoti hai..." promise off it would be wrong half the year and
 * different per pair. Those four are therefore aggregated here into
 * epoch-aligned buckets by the same function the training data used - see
 * aggregateCandles in ml/features.js. Ranges are chosen so every timeframe
 * comes back with about 320 candles, which the model (200 minimum) and the
 * indicators both need; a 5-day range at 30m would have given about 170.
 */
async function fetchCandlesFor(symbol: SymbolId, interval: Timeframe | "60m"): Promise<Candle[]> {
  return (await fetchCandlesWithSource(symbol, interval)).candles;
}

/**
 * Wahi candles, lekin is dafa ye bhi saath hai ke wo aayen kahan se.
 * Crypto par source hamesha Coinbase nahi hota, aur screen par ghalat
 * naam likhna member se jhoot hai.
 */
async function fetchCandlesWithSource(
  symbol: SymbolId, interval: Timeframe | "60m",
): Promise<{ candles: Candle[]; source: string }> {
  const tf: Timeframe = interval === "60m" ? "1h" : interval;
  const sec = TIMEFRAME_SEC[tf];
  if (isForex(symbol)) {
    if (symbol === "XAU/USD" || symbol === "XAG/USD") {
      // Fresh spot chain: biquote -> OKX (basis-adjusted) -> Yahoo delayed.
      const subPlan: Record<Timeframe, { iv: string; okx: string; sub: number; limit: number }> = {
        "1m": { iv: "1m", okx: "1m", sub: 60, limit: 320 },
        "5m": { iv: "5m", okx: "5m", sub: 300, limit: 320 },
        "10m": { iv: "5m", okx: "5m", sub: 300, limit: 700 },
        "15m": { iv: "15m", okx: "15m", sub: 900, limit: 320 },
        "30m": { iv: "15m", okx: "15m", sub: 900, limit: 700 },
        "1h": { iv: "1h", okx: "1H", sub: 3600, limit: 320 },
        "4h": { iv: "4h", okx: "4H", sub: 14400, limit: 320 },
      };
      const mp = subPlan[tf];
      const finish = (src: Candle[], source: string) => ({
        candles: (mp.sub === sec ? src : (aggregateCandles(src, mp.sub * 1000, sec * 1000) as Candle[])).slice(-320),
        source,
      });
      // biquote (taaza spot) + OKX history (purani, basis-adjusted) merge:
      // biquote ~300 bars cap hai, 10m/30m ko zyada history chahiye.
      const [bq, okx] = await Promise.all([
        fetchBiquoteCandles(symbol, mp.iv, mp.limit).catch(() => null),
        fetchOkxMetalHistory(symbol, mp.okx, mp.limit).catch(() => [] as Candle[]),
      ]);
      if (bq && bq.length >= 50 && !candlesTooOld(bq, mp.sub)) {
        const byTime = new Map<number, Candle>();
        for (const c of okx) byTime.set(c.t, c);
        for (const c of bq) byTime.set(c.t, c); // spot candle jeet-ti hai
        const merged = [...byTime.values()].sort((a, b) => a.t - b.t).slice(-mp.limit);
        return finish(merged, sourceLabel(symbol));
      }
      if (okx.length >= 100 && !candlesTooOld(okx, mp.sub)) {
        metalTickAgeSec.set(symbol, 0);
        return finish(okx.slice(-mp.limit), symbol === "XAU/USD" ? "Live gold · exchange feed, spot-adjusted" : "Live silver · exchange feed, spot-adjusted");
      }
      metalTickAgeSec.delete(symbol);
    }
    const ticker = FOREX_TICKERS[symbol];
    const plan: Record<Timeframe, { iv: string; sub: number; range: string; keep: number }> = {
      "1m": { iv: "1m", sub: 60, range: "2d", keep: 320 },
      "5m": { iv: "5m", sub: 300, range: "5d", keep: 320 },
      "10m": { iv: "5m", sub: 300, range: "1mo", keep: 760 },
      "15m": { iv: "15m", sub: 900, range: "1mo", keep: 320 },
      "30m": { iv: "30m", sub: 1800, range: "1mo", keep: 320 },
      "1h": { iv: "60m", sub: 3600, range: "3mo", keep: 320 },
      "4h": { iv: "60m", sub: 3600, range: "6mo", keep: 1500 },
    };
    const q = plan[tf];
    const src = await fetchYahooCandles(ticker, q.iv, q.sub, { range: q.range, keep: q.keep });
    const candles = q.sub === sec ? src : (aggregateCandles(src, q.sub * 1000, sec * 1000) as Candle[]).slice(-320);
    const yahooLabel = symbol === "XAU/USD" ? "Yahoo Finance · Gold (GC=F, delayed)"
      : symbol === "XAG/USD" ? "Yahoo Finance · Silver (SI=F, delayed)" : sourceLabel(symbol);
    return { candles, source: yahooLabel };
  }
  const plan: Record<Timeframe, { sub: number; wanted: number }> = {
    "1m": { sub: 60, wanted: 320 }, "5m": { sub: 300, wanted: 320 },
    "10m": { sub: 300, wanted: 680 }, "15m": { sub: 900, wanted: 320 },
    "30m": { sub: 900, wanted: 680 }, "1h": { sub: 3600, wanted: 320 },
    "4h": { sub: 3600, wanted: 1320 },
  };
  const q = plan[tf];
  let coinbaseError = "Coinbase se data nahi aaya.";
  try {
    const src = await fetchCandles(symbol as CryptoId, q.sub, q.wanted);
    const candles = q.sub === sec ? src : (aggregateCandles(src, q.sub * 1000, sec * 1000) as Candle[]).slice(-320);
    if (candles.length && !candlesTooOld(candles, sec)) return { candles, source: "Coinbase" };
    coinbaseError = candles.length
      ? "Coinbase purani candles de raha hai."
      : "Coinbase se khaali data aaya.";
  } catch (e) {
    coinbaseError = e instanceof Error ? e.message : coinbaseError;
  }
  // Coinbase band hai, to backup. Kraken par 30m aur 4H native hain, is
  // liye yahan sirf 10m aggregate hota hai.
  const krakenPlan: Record<Timeframe, { minutes: number; sub: number }> = {
    "1m": { minutes: 1, sub: 60 }, "5m": { minutes: 5, sub: 300 },
    "10m": { minutes: 5, sub: 300 }, "15m": { minutes: 15, sub: 900 },
    "30m": { minutes: 30, sub: 1800 }, "1h": { minutes: 60, sub: 3600 },
    "4h": { minutes: 240, sub: 14400 },
  };
  const k = krakenPlan[tf];
  try {
    const src = await fetchKrakenCandles(symbol as CryptoId, k.minutes);
    const candles = (k.sub === sec ? src : (aggregateCandles(src, k.sub * 1000, sec * 1000) as Candle[])).slice(-320);
    if (!candles.length) throw new Error("Kraken se khaali data aaya.");
    return { candles, source: "Kraken · backup (Coinbase band hai)" };
  } catch (e) {
    const krakenError = e instanceof Error ? e.message : "Kraken se data nahi aaya.";
    throw new Error(`Crypto ke dono data raastay band hain. ${coinbaseError} ${krakenError} Thori dair baad dobara try karo.`);
  }
}

type PairAnalysis = {
  candles: Candle[];
  a: Analysis;
  nowMs: number;
  signalCandle: Candle;
  forming: Candle | undefined;
  stale: boolean;
  /** Feed delayed hai lekin market khuli hai: signal KAMZOR + warning. */
  delayedFeed: boolean;
  /** Aakhri candle purani hai: market band, signal nahi. */
  marketClosed: boolean;
  /** Yahoo tick ki umar second mein; gold/silver/DXY 10 minute delayed hain. */
  tickAgeSec: number | null;
  forex: boolean;
  source: string;
  htfs: HtfSeries[];
  calendar: CalendarResult;
  /** Sirf 5m par: direction model ki 4 cross-asset features. */
  dxyCandles: Candle[] | null;
};

// Baray timeframe maloomat hain, veto nahi — hard filter test kiya gaya tha
// aur wo signals ka bara hissa kha jata tha. 30m ke liye 15m HTF ka koi
// matlab nahi, is liye har timeframe ke apne do baray timeframe hain.
const HTF_SPEC: Record<BinaryInterval, { label: string; interval: Timeframe }[]> = {
  "1m": [{ label: "5m", interval: "5m" }, { label: "15m", interval: "15m" }],
  "5m": [{ label: "15m", interval: "15m" }, { label: "1h", interval: "1h" }],
  "10m": [{ label: "30m", interval: "30m" }, { label: "1h", interval: "1h" }],
  "15m": [{ label: "1h", interval: "1h" }, { label: "4h", interval: "4h" }],
  "30m": [{ label: "1h", interval: "1h" }, { label: "4h", interval: "4h" }],
};

// DXY har 5m request par dobara laana bekar hai: scan mein 21 pairs hain aur
// DXY un sab ke liye ek hi series hai. 30 second ka cache, aur cache candle
// ki hadd paar nahi karta kyunke chalti candle hi feature hai.
let dxyCache: { at: number; promise: Promise<Candle[]> } | null = null;
function fetchDxy5m(): Promise<Candle[]> {
  const now = Date.now();
  const boundary = Math.floor(now / 300_000) * 300_000;
  if (dxyCache && dxyCache.at >= boundary && now - dxyCache.at < 30_000) return dxyCache.promise;
  const promise = fetchCandlesFor("DXY", "5m").catch(() => [] as Candle[]);
  dxyCache = { at: now, promise };
  return promise;
}

async function fetchPairAnalysis(symbol: SymbolId, interval: BinaryInterval): Promise<PairAnalysis> {
  const intervalSec = TIMEFRAME_SEC[interval];
  const htfSpec = HTF_SPEC[interval];
  // Everything in parallel, and the clock is read afterwards: prepSeconds
  // has to describe the moment the member sees the answer, not the moment
  // the server started fetching. HTF na aaye to signal phir bhi banta hai —
  // wo maloomat hai, darja us se nahi banta, aur 4H crypto par Coinbase ki
  // kai requests lagti hain to ek HTF ki nakami poora jawab nahi girani
  // chahiye.
  const [main, calendar, dxyCandles, ...htfCandles] = await Promise.all([
    fetchCandlesWithSource(symbol, interval), fetchCalendar(),
    interval === "5m" ? fetchDxy5m() : Promise.resolve(null),
    ...htfSpec.map((spec) => fetchCandlesFor(symbol, spec.interval).catch(() => [] as Candle[])),
  ]);
  let nowMs = Date.now();
  // Fetching across a candle boundary leaves the last candle closed and no
  // forming one in the payload. One refetch fixes it; without this the bot
  // would say "market band hai" for a few seconds every minute.
  let live = main.candles;
  let source = main.source;
  const lastT = live[live.length - 1]?.t ?? 0;
  if (lastT + intervalSec * 1000 <= nowMs && nowMs - lastT <= intervalSec * 1000 * 3) {
    const again = await fetchCandlesWithSource(symbol, interval).catch(() => null);
    if (again) { live = again.candles; source = again.source; }
    nowMs = Date.now();
  }
  const htfs = htfSpec.map((spec, i) => htfSeriesFrom(spec.label, htfCandles[i] ?? [], TIMEFRAME_SEC[spec.interval], nowMs));

  const a = analyze(live, intervalSec, nowMs, htfs);
  const signalCandle = live[a.signalIndex];
  if (!signalCandle) throw new Error("Signal candle nahi mili. Dobara try karo.");
  let forming = live[a.closedCount];
  const lastCandle = live[live.length - 1];
  const tickAgeSec = metalTickAgeSec.get(symbol) ?? (isForex(symbol) ? (yahooTickAgeSec.get(FOREX_TICKERS[symbol]) ?? null) : null);
  // Delayed feed (gold/silver/DXY, ~10 min) par chalti candle series mein
  // hoti hi nahi — aakhri candle bhi band shuda hai. Azan ki hidayat:
  // GENERATE par direction must. To maujooda candle ki jagah aakhri price
  // wali ek khaali candle khari kar do; direction aakhri band candles se
  // banti hai, darja KAMZOR aur warning saaf (binaryStateFor mein).
  if (!forming && lastCandle && (tickAgeSec == null || tickAgeSec < 3600)
      && nowMs - lastCandle.t < Math.max(15 * 60_000, intervalSec * 1000 * 2 + 15 * 60_000)) {
    forming = {
      t: Math.floor(nowMs / (intervalSec * 1000)) * intervalSec * 1000,
      o: lastCandle.c, h: lastCandle.c, l: lastCandle.c, c: lastCandle.c, v: 0,
    };
    const withForming = [...live.slice(0, a.closedCount), forming];
    a.provisional = exhaustionAt(withForming, computeIndicators(withForming), a.closedCount, adxSeries(withForming));
    live = withForming;
  }
  // Tick 3 minute se purana ho to price asal market se peeche hai — gold,
  // silver aur DXY ki Yahoo feed hamesha ~10 minute delayed rehti hai
  // (22 Dec 2026 live naapa). Aisi price par binary signal ghalat hoga,
  // is liye stale mana jayega chahe candle ka open time fresh lage.
  const delayedFeed = tickAgeSec != null && tickAgeSec > 180;
  // Delayed feed par aakhri candle ka time purana hoga hi — wo band market
  // nahi hai jab tak tick ek ghantay se kam purana hai.
  const marketClosed = delayedFeed && (tickAgeSec ?? 0) < 3600
    ? false
    : lastCandle ? nowMs - lastCandle.t > Math.max(intervalSec * 1000 * 3, 15 * 60_000) : true;
  const stale = delayedFeed || marketClosed;
  // DXY bhi delayed hai: us ki purani features model ko dena ghalat hai,
  // NaN (training mein weekend par tha) us se behtar hai.
  const dxyFresh = (yahooTickAgeSec.get(FOREX_TICKERS.DXY) ?? 0) <= 180;
  return { candles: live, a, nowMs, signalCandle, forming, stale, delayedFeed, marketClosed, tickAgeSec, forex: isForex(symbol), source, htfs, calendar, dxyCandles: dxyFresh ? dxyCandles : null };
}

/**
 * The binary state for one user action. `phase: "generate"` reads the
 * forming candle and never returns a signal for a candle already running;
 * `phase: "confirm"` judges the candle the pre-alert named, now closed.
 */
function binaryStateFor(args: {
  symbol: SymbolId;
  interval: BinaryInterval;
  pair: PairAnalysis;
  phase: "generate" | "confirm";
  confirmCandleAt?: string;
}): BinaryState {
  const { symbol, interval, pair } = args;
  const intervalSec = TIMEFRAME_SEC[interval];
  const { a, candles, nowMs } = pair;
  const khaali = { tier: null, tierStats: null, setupKind: null, rank: null, infoOnly: symbol === "DXY", mtg: null } as const;
  const iso = (ms: number) => new Date(ms).toISOString();

  if (pair.marketClosed || (!pair.forming && args.phase === "generate")) {
    const ex = exhaustionAt(candles.slice(0, a.closedCount), a.ind, a.signalIndex, a.adx);
    return {
      state: "NO_TRADE", direction: null, strength: null, score: ex?.score ?? 0, ...khaali,
      probability: null, decisionSource: "rules", reasonCode: "market_closed",
      reason: pair.forex
        ? "Market band hai — aakhri candle purani hai (weekend ya session band). Band market par signal dena andaza hai. Crypto 24/7 khula hai, ya forex ke khulne ka intezar karo."
        : "Feed purani hai, chalti candle nahi mil rahi. Thori dair baad dobara try karo.",
      warnings: [], checks: ex?.checks ?? [], htfAgree: 0, htfTotal: pair.htfs.length,
      candleTime: null, confirmAt: null, entryAt: null, entryPrice: null,
      prepSeconds: null, prepTooShort: false, lateBySeconds: null, stillTradeable: null,
      confirmRetryAfterMs: null, whatWouldConfirm: [], whatWouldCancel: [],
      headline: "NO TRADE — market band hai",
    };
  }

  if (args.phase === "confirm") {
    const wanted = args.confirmCandleAt ? Date.parse(args.confirmCandleAt) : NaN;
    const idx = Number.isFinite(wanted) ? candles.findIndex((c) => c.t === wanted) : a.signalIndex;
    const candle = idx >= 0 ? candles[idx] : undefined;
    if (!candle || idx >= a.closedCount) {
      // The feed has not published the closed candle yet. The client may
      // retry this one confirm a few times; it is not a refresh loop.
      return {
        state: "CONFIRM_PENDING", direction: null, strength: null, score: 0, ...khaali,
        probability: null, decisionSource: "rules", reasonCode: null,
        reason: "Candle band ho gayi hai lekin feed ne abhi band candle nahi di. Chand second mein dobara check karo.",
        warnings: [], checks: [], htfAgree: 0, htfTotal: pair.htfs.length,
        candleTime: Number.isFinite(wanted) ? iso(wanted) : null,
        confirmAt: Number.isFinite(wanted) ? iso(wanted + intervalSec * 1000) : null,
        entryAt: Number.isFinite(wanted) ? iso(wanted + intervalSec * 1000) : null,
        entryPrice: null, prepSeconds: null, prepTooShort: false,
        lateBySeconds: Number.isFinite(wanted) ? Math.round((nowMs - (wanted + intervalSec * 1000)) / 1000) : null,
        stillTradeable: null, confirmRetryAfterMs: 2000,
        whatWouldConfirm: [], whatWouldCancel: [], headline: "Candle ka intezar…",
      };
    }
    const ex = exhaustionAt(candles.slice(0, a.closedCount), a.ind, idx, a.adx);
    if (!ex) throw new Error("Indicators tayyar nahi hue. Dobara try karo.");
    const entryMs = candle.t + intervalSec * 1000;
    const news = newsCheckForPair(pair.calendar, symbol, entryMs);
    // Candles up to and including the named candle only: a late confirmation
    // must not let later candles leak into the model's features.
    const d = decideBinary({
      symbol, interval, candleTimeMs: candle.t, intervalSec, htfs: pair.htfs,
      exhaustion: ex, newsBlock: news.block, newsWarning: news.warning,
      feedWarning: pair.delayedFeed ? `Is pair ki free feed ${Math.round((pair.tickAgeSec ?? 600) / 60)} minute delayed hai — price asal market se peeche hai. Direction sirf maloomat ke liye hai, sab se kamzor darja, is par trade mat lo. BTC ya forex pair par feed fresh hai.` : null,
      model: assessMl({ symbol, interval, intervalSec, candles: candles.slice(0, idx + 1), dxyCandles: pair.dxyCandles }),
    });
    const lateBySeconds = Math.max(0, Math.round((nowMs - entryMs) / 1000));
    // Entry is the candle that just opened. Past a quarter of it, the price
    // the member gets is no longer the price the signal was about. KAMZOR
    // kabhi tradeable nahi hota, chahe confirmation kitni hi jaldi aaye.
    const stillTradeable = d.kind === "SIGNAL" && d.tier !== "kamzor" && lateBySeconds <= intervalSec / 4;
    const taraf = d.direction === "BUY" ? "UPAR" : "NEECHE";
    return decisionToState(d, {
      // Cancel sirf rukawat par hai. Darja gir jaye to ye cancel nahi hai —
      // direction aur final darja dono jatay hain, aur screen kehti hai ke
      // candle beech mein band hui.
      state: d.kind === "SIGNAL" ? "CONFIRMED" : "CANCELLED",
      candleTime: iso(candle.t), confirmAt: iso(entryMs), entryAt: iso(entryMs),
      entryPrice: candles[idx + 1]?.o ?? null,
      prepSeconds: 0, lateBySeconds, stillTradeable,
      headline: d.kind !== "SIGNAL"
        ? "Rukawat aa gayi — ye trade nahi hai"
        : d.tier === "kamzor"
          ? `${taraf}, lekin KAMZOR — ye trade chhor do`
          : stillTradeable
            ? `${taraf} — abhi lo, entry candle khul chuki hai`
            : `${taraf} tha, lekin entry candle ka ${lateBySeconds} second guzar gaya — ye trade chhor do`,
      warnings: [...d.warnings, ...(d.kind === "SIGNAL" && d.tier !== "kamzor" && !stillTradeable
        ? ["Der ho gayi hai. Guzri hui entry ke peeche bhagna backtest mein shamil nahi tha."] : [])],
    });
  }

  // Generate: the forming candle is the only honest thing to talk about.
  const forming = pair.forming as Candle;
  const confirmMs = forming.t + intervalSec * 1000;
  const prepSeconds = Math.max(0, Math.round((confirmMs - nowMs) / 1000));
  const ex = a.provisional;
  if (!ex) throw new Error("Indicators tayyar nahi hue. Dobara try karo.");
  const news = newsCheckForPair(pair.calendar, symbol, confirmMs);
  // Provisional: the forming candle stands in as the last candle, exactly
  // as the exhaustion score already treats it. The confirmation reruns this
  // on the closed candle, which is the only version that can become a trade.
  const model = assessMl({ symbol, interval, intervalSec, candles: candles.slice(0, a.closedCount + 1), dxyCandles: pair.dxyCandles });
  const d = decideBinary({
    symbol, interval, candleTimeMs: forming.t, intervalSec, htfs: pair.htfs,
    exhaustion: ex, newsBlock: news.block, newsWarning: news.warning,
      feedWarning: pair.delayedFeed ? `Is pair ki free feed ${Math.round((pair.tickAgeSec ?? 600) / 60)} minute delayed hai — price asal market se peeche hai. Direction sirf maloomat ke liye hai, sab se kamzor darja, is par trade mat lo. BTC ya forex pair par feed fresh hai.` : null, model,
  });
  const timing = {
    candleTime: iso(forming.t), confirmAt: iso(confirmMs), entryAt: iso(confirmMs),
    prepSeconds, prepTooShort: prepSeconds < 10,
  };
  if (d.kind !== "SIGNAL")
    return decisionToState(d, {
      ...timing, state: "NO_TRADE",
      headline: d.reasonCode === "news_blackout" ? "NEWS — TRADE MAT LO"
        : d.reasonCode === "session_excluded" ? "ROLLOVER — is waqt forex nahi"
        : "Is pair par jawab nahi mil sakta",
    });

  const { confirm, cancel } = confirmConditions(ex, model);
  const kamzor = d.tier === "kamzor";
  return decisionToState(d, {
    ...timing,
    state: "PRE_ALERT",
    reasonCode: null, reason: null,
    whatWouldConfirm: confirm, whatWouldCancel: cancel,
    headline: kamzor
      ? `${symbol} ${d.direction === "BUY" ? "UPAR" : "NEECHE"} — lekin KAMZOR, is par trade mat lo`
      : `TAYYAR RAHO — ${symbol} ${d.direction === "BUY" ? "UPAR" : "NEECHE"} ban sakta hai`,
    warnings: [...d.warnings,
      kamzor
        ? "Candle abhi chal rahi hai, to band honay tak darja badal sakta hai. Candle ke aakhri hisse mein dobara GENERATE karo — setup aksar wahin banta hai."
        : "Ye signal NAHI hai. Candle abhi chal rahi hai aur kahin bhi band ho sakti hai — tayyari kar lo, entry confirmation ke baad hi lo.",
      ...(!kamzor && timing.prepTooShort ? [`Sirf ${prepSeconds} second bache hain — tayyari ka waqt bohat kam hai. Agar broker khula nahi hai to ye trade chhor do.`] : []),
      // 30m par TAYYAR RAHO aadha ghanta pehle aata hai. Itni dair mein
      // chalti candle kahin bhi band ho sakti hai, to confirm ka waqt aur
      // ye baat dono saaf honi chahiyein, warna member aadha ghanta pehle
      // trade le lay ga.
      ...(!kamzor && intervalSec >= 900
        ? [`Ye ${interval} ki candle hai aur confirmation ${Math.round(prepSeconds / 60)} minute baad aayegi, candle band honay par. Itni dair mein candle kahin bhi band ho sakti hai — abhi trade mat lagao, sirf tayyari karo.`]
        : []),
    ],
  });
}
/**
 * Record a CONFIRMED signal in the live log (once per candle) and settle old
 * pending rows. Sirf MAZBOOT aur THEEK jatay hain: KAMZOR log mein aaye to
 * log ka Win% usi se bhar jayega aur phir koi number qaabil-e-bharosa nahi
 * rahay ga. Pre-alerts bhi kabhi nahi — logging them was how v1's log
 * filled with trades nobody should have taken. Settlement now
 * judges the entry candle against its own open, which is the price a member
 * actually got.
 */
async function recordSignal(
  symbol: SymbolId,
  interval: BinaryInterval,
  intervalSec: number,
  candles: Candle[],
  binary: BinaryState,
  nowMs: number,
): Promise<void> {
  const db = getDb();
  if (binary.state === "CONFIRMED" && binary.tier !== "kamzor" && binary.tier && binary.direction && binary.candleTime && (binary.lateBySeconds ?? 0) <= intervalSec) {
    const candleTime = Date.parse(binary.candleTime);
    const sig = candles.find((c) => c.t === candleTime);
    await db
      .insert(schema.signalLog)
      .values({
        symbol, interval, candleTime,
        direction: binary.direction,
        entryPrice: binary.entryPrice ?? sig?.c ?? 0,
        // Darja, 19 Dec 2026 se: 3 = MAZBOOT, 2 = THEEK. Is se purani rows
        // mein yahan exhaustion score tha (0-5), to purani rows ko darja
        // mat parho. Alag column is liye nahi banaya ke deploy ke saath DB
        // migration bhi chalani parti; UI ye field parhti hi nahi.
        confidence: binary.tier === "mazboot" ? 3 : 2,
        outcome: "pending",
      })
      .onConflictDoNothing();
  }
  const pending = await db
    .select()
    .from(schema.signalLog)
    .where(and(
      eq(schema.signalLog.symbol, symbol),
      eq(schema.signalLog.interval, interval),
      eq(schema.signalLog.outcome, "pending"),
    ))
    .limit(50);
  const byTime = new Map(candles.map((c) => [c.t, c]));
  for (const row of pending) {
    const entry = byTime.get(row.candleTime + intervalSec * 1000);
    if (!entry || entry.t + intervalSec * 1000 > nowMs) continue;
    if (entry.c === entry.o) continue; // tie: neither win nor loss
    const won = row.direction === "BUY" ? entry.c > entry.o : entry.c < entry.o;
    await db.update(schema.signalLog).set({ outcome: won ? "win" : "loss" }).where(eq(schema.signalLog.id, row.id));
  }
  const all = await db
    .select({ id: schema.signalLog.id })
    .from(schema.signalLog)
    .where(and(eq(schema.signalLog.symbol, symbol), eq(schema.signalLog.interval, interval)))
    .orderBy(desc(schema.signalLog.candleTime));
  if (all.length > 200)
    for (const extra of all.slice(200)) await db.delete(schema.signalLog).where(eq(schema.signalLog.id, extra.id));
}


// Admin key — SIRF server par, env var se. Netlify dashboard mein
// ADMIN_KEY set karo (Azan ki personal key — wo khud likhta hai).
// Env var khaali ho to admin login kabhi nahi khulta (safe default).
// Ye key kahin UI, member list ya client bundle mein nahi dikhti.
const ADMIN_KEY = (process.env.ADMIN_KEY ?? "").trim().toUpperCase();

function adminKeyOk(key: string | undefined): boolean {
  if (!ADMIN_KEY) return false;
  if (!key) return false;
  const given = key.trim().toUpperCase();
  if (given.length !== ADMIN_KEY.length) return false;
  let diff = 0;
  for (let i = 0; i < ADMIN_KEY.length; i++) {
    diff |= given.charCodeAt(i) ^ ADMIN_KEY.charCodeAt(i);
  }
  return diff === 0;
}

function normalizeKey(key: string): string {
  return key.trim().toUpperCase();
}

/**
 * Member key check + device binding. Pehli kamyab login par device bandh
 * jata hai; doosra device reject hota hai. `countUse` sirf asal login
 * (verifyKey) par true hai — getSignal ki polling use-count nahi barhati.
 * Wajah (ghalat key / revoked / doosra device / time khatam) caller ko
 * NAHI batayi jati.
 * DEMO key (is_demo = 1): kisi device se nahi bandhti — har device par
 * chalti hai. expires_at guzar jaye to key khud band ho jati hai.
 */
async function memberKeyOk(
  key: string,
  deviceId: string,
  countUse: boolean,
): Promise<boolean> {
  const code = normalizeKey(key);
  if (!code || !deviceId) return false;
  const db = getDb();
  const rows = await db
    .select()
    .from(schema.memberKeys)
    .where(eq(schema.memberKeys.keyCode, code))
    .limit(1);
  const row = rows[0];
  if (!row || row.status !== "active") return false;
  if (row.expiresAt != null && Date.now() > row.expiresAt.getTime()) return false;
  const isDemo = row.isDemo === 1;
  if (!isDemo && row.deviceId != null && row.deviceId !== deviceId) return false;
  const patch: { deviceId?: string; useCount?: number; lastUsedAt?: Date } = {};
  if (!isDemo && row.deviceId == null) patch.deviceId = deviceId;
  if (countUse) {
    patch.useCount = row.useCount + 1;
    patch.lastUsedAt = new Date();
  }
  if (Object.keys(patch).length > 0) {
    await db.update(schema.memberKeys).set(patch).where(eq(schema.memberKeys.id, row.id));
  }
  return true;
}

function generateMemberKeyCode(): string {
  // Confusing characters (0/O, 1/I) nahi hain — key WhatsApp par bhejni hai.
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  const chars = [...bytes].map((b) => alphabet[b % alphabet.length] ?? "A");
  return `AZN-${chars.slice(0, 4).join("")}-${chars.slice(4).join("")}`;
}

const memberKeyOut = z.object({
  id: z.number(),
  label: z.string(),
  keyCode: z.string(),
  status: z.enum(["active", "revoked"]),
  deviceBound: z.boolean(),
  deviceShort: z.string().nullable(),
  useCount: z.number(),
  lastUsedAt: z.string().nullable(),
  isDemo: z.boolean(),
  expiresAt: z.string().nullable(),
  createdAt: z.string(),
});

type MemberKeyOut = z.infer<typeof memberKeyOut>;

function toMemberKeyOut(row: typeof schema.memberKeys.$inferSelect): MemberKeyOut {
  return {
    id: row.id,
    label: row.label,
    keyCode: row.keyCode,
    status: row.status,
    deviceBound: row.deviceId != null,
    deviceShort: row.deviceId ? row.deviceId.slice(0, 8) : null,
    useCount: row.useCount,
    lastUsedAt: row.lastUsedAt ? row.lastUsedAt.toISOString() : null,
    isDemo: row.isDemo === 1,
    expiresAt: row.expiresAt ? row.expiresAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
  };
}

// ---------------------------------------------------------------------------
// Visit counter + admin stats (visits table)
// ---------------------------------------------------------------------------

// PKT din ki shuruaat, ms epoch mein. PKT = UTC+5, DST nahi hota.
function pktDayStartMs(now: number = Date.now()): number {
  const shifted = new Date(now + 5 * 60 * 60 * 1000);
  shifted.setUTCHours(0, 0, 0, 0);
  return shifted.getTime() - 5 * 60 * 60 * 1000;
}

async function recordVisit(kind: "visit" | "login", deviceId: string): Promise<void> {
  const db = getDb();
  await db.insert(schema.visits).values({ kind, deviceId, createdAt: Date.now() });
}

// Login record kabhi login ko fail nahi karne deta — error khamoshi se nigal lo.
async function recordLoginSafe(deviceId: string): Promise<void> {
  try {
    await recordVisit("login", deviceId);
  } catch {
    /* stats ki wajah se login nahi rukna chahiye */
  }
}

export const Actions = {
  trackVisit: defineAction({
    description:
      "Visit counter (public, koi key nahi chahiye): lock screen khulne par aik dafa call hota hai. Aik device ki aik PKT din mein sirf aik 'visit' ginti hoti hai — dobara call par kuch nahi hota. Kabhi throw nahi karta, taake stats ki kharabi lock screen ko na tore.",
    request: z.object({
      deviceId: z.string().trim().min(8).max(128),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(args): Promise<{ ok: boolean }> {
      try {
        const db = getDb();
        const dayStart = pktDayStartMs();
        const existing = await db
          .select({ id: schema.visits.id })
          .from(schema.visits)
          .where(
            and(
              eq(schema.visits.kind, "visit"),
              eq(schema.visits.deviceId, args.deviceId),
              gte(schema.visits.createdAt, dayStart),
            ),
          )
          .limit(1);
        if (existing.length === 0) {
          await recordVisit("visit", args.deviceId);
        }
      } catch {
        /* visit counter kabhi lock screen nahi torta */
      }
      return { ok: true };
    },
  }),

  verifyKey: defineAction({
    description:
      "Checks an access key server-side: the master key opens the bot as admin (signals plus the Admin Panel inside Settings), a member key opens signals only from its bound device (first login binds the device) with no key management. Wrong, revoked, or other-device keys all return the same generic failure.",
    request: z.object({
      key: z.string().trim().min(1).max(64),
      deviceId: z.string().trim().min(8).max(128),
    }),
    response: z.object({ ok: z.boolean(), role: z.enum(["admin", "member"]).nullable() }),
    async handler(args): Promise<{ ok: boolean; role: "admin" | "member" | null }> {
      if (adminKeyOk(args.key)) {
        await recordLoginSafe(args.deviceId);
        return { ok: true, role: "admin" };
      }
      const ok = await memberKeyOk(args.key, args.deviceId, true);
      if (ok) await recordLoginSafe(args.deviceId);
      return ok ? { ok: true, role: "member" } : { ok: false, role: null };
    },
  }),

  adminListKeys: defineAction({
    description:
      "Admin only (master key verified server-side): lists every member key with label, code, status, bound device, use count and last used time.",
    request: z.object({ adminKey: z.string().max(64) }),
    response: z.object({ ok: z.boolean(), keys: z.array(memberKeyOut) }),
    async handler(args): Promise<{ ok: boolean; keys: MemberKeyOut[] }> {
      if (!adminKeyOk(args.adminKey)) return { ok: false, keys: [] };
      const db = getDb();
      const rows = await db
        .select()
        .from(schema.memberKeys)
        .orderBy(desc(schema.memberKeys.createdAt))
        .limit(500);
      return { ok: true, keys: rows.map(toMemberKeyOut) };
    },
  }),

  adminCreateKey: defineAction({
    description:
      "Admin only (master key verified server-side): creates a new personal member key with the given name/label and returns it so the admin can copy and send it privately. Demo key (isDemo) kisi device se nahi bandhti — har device par chalti hai — aur expiresInMinutes guzarne par khud band ho jati hai.",
    request: z.object({
      adminKey: z.string().max(64),
      label: z.string().trim().min(1).max(60),
      isDemo: z.boolean().optional(),
      expiresInMinutes: z.number().int().min(1).max(60 * 24 * 30).optional(),
    }),
    response: z.object({ ok: z.boolean(), key: memberKeyOut.nullable() }),
    async handler(args): Promise<{ ok: boolean; key: MemberKeyOut | null }> {
      if (!adminKeyOk(args.adminKey)) return { ok: false, key: null };
      const db = getDb();
      const isDemo = args.isDemo === true;
      const expiresAt =
        isDemo && args.expiresInMinutes
          ? new Date(Date.now() + args.expiresInMinutes * 60 * 1000)
          : null;
      for (let attempt = 0; attempt < 10; attempt++) {
        const code = generateMemberKeyCode();
        const existing = await db
          .select({ id: schema.memberKeys.id })
          .from(schema.memberKeys)
          .where(eq(schema.memberKeys.keyCode, code))
          .limit(1);
        if (existing.length > 0) continue;
        const inserted = await db
          .insert(schema.memberKeys)
          .values({ label: args.label, keyCode: code, isDemo: isDemo ? 1 : 0, expiresAt })
          .returning();
        const row = inserted[0];
        if (row) return { ok: true, key: toMemberKeyOut(row) };
      }
      return { ok: false, key: null };
    },
  }),

  adminRevokeKey: defineAction({
    description:
      "Admin only (master key verified server-side): revokes a member key so it can no longer log in or fetch signals, or reactivates a revoked key.",
    request: z.object({
      adminKey: z.string().max(64),
      id: z.number().int().positive(),
      revoked: z.boolean(),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(args): Promise<{ ok: boolean }> {
      if (!adminKeyOk(args.adminKey)) return { ok: false };
      const db = getDb();
      await db
        .update(schema.memberKeys)
        .set({ status: args.revoked ? "revoked" : "active" })
        .where(eq(schema.memberKeys.id, args.id));
      return { ok: true };
    },
  }),

  adminResetDevice: defineAction({
    description:
      "Admin only (master key verified server-side): clears a member key's device binding so the member can log in from a new phone (the next login binds that device).",
    request: z.object({
      adminKey: z.string().max(64),
      id: z.number().int().positive(),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(args): Promise<{ ok: boolean }> {
      if (!adminKeyOk(args.adminKey)) return { ok: false };
      const db = getDb();
      await db
        .update(schema.memberKeys)
        .set({ deviceId: null })
        .where(eq(schema.memberKeys.id, args.id));
      return { ok: true };
    },
  }),

  adminStats: defineAction({
    description:
      "Admin only (master key verified server-side): visit/login/member/signal counts Admin Panel ke stats strip ke liye. 'Aaj' ka matlab PKT din hai. Agar visits table abhi nahi bani (schema run nahi hua) to visit/login numbers zero milte hain — baaki counts phir bhi kaam karte hain.",
    request: z.object({ adminKey: z.string().max(64) }),
    response: z.object({
      ok: z.boolean(),
      totalVisits: z.number(),
      todayVisits: z.number(),
      totalLogins: z.number(),
      todayLogins: z.number(),
      totalMembers: z.number(),
      activeMembers: z.number(),
      totalSignals: z.number(),
      signalsToday: z.number(),
    }),
    async handler(args): Promise<{
      ok: boolean;
      totalVisits: number;
      todayVisits: number;
      totalLogins: number;
      todayLogins: number;
      totalMembers: number;
      activeMembers: number;
      totalSignals: number;
      signalsToday: number;
    }> {
      const zero = {
        ok: false,
        totalVisits: 0,
        todayVisits: 0,
        totalLogins: 0,
        todayLogins: 0,
        totalMembers: 0,
        activeMembers: 0,
        totalSignals: 0,
        signalsToday: 0,
      };
      if (!adminKeyOk(args.adminKey)) return zero;
      const db = getDb();
      const dayStart = pktDayStartMs();
      let totalVisits = 0;
      let todayVisits = 0;
      let totalLogins = 0;
      let todayLogins = 0;
      try {
        const rows = await db
          .select({ kind: schema.visits.kind, createdAt: schema.visits.createdAt })
          .from(schema.visits);
        for (const row of rows) {
          if (row.kind === "visit") {
            totalVisits++;
            if (row.createdAt >= dayStart) todayVisits++;
          } else if (row.kind === "login") {
            totalLogins++;
            if (row.createdAt >= dayStart) todayLogins++;
          }
        }
      } catch {
        // visits table abhi nahi bani — visit/login numbers zero hi rahen.
      }
      const members = await db.select({ status: schema.memberKeys.status }).from(schema.memberKeys);
      const signals = await db
        .select({ createdAt: schema.signalLog.createdAt })
        .from(schema.signalLog);
      return {
        ok: true,
        totalVisits,
        todayVisits,
        totalLogins,
        todayLogins,
        totalMembers: members.length,
        activeMembers: members.filter((m) => m.status === "active").length,
        totalSignals: signals.length,
        signalsToday: signals.filter((s) => s.createdAt.getTime() >= dayStart).length,
      };
    },
  }),

  getSignal: defineAction({
    description:
      "One user action, one answer, and never a signal for a candle already running. Binary runs 1m/5m/10m/15m/30m. phase=generate reads the forming candle and always returns a direction with its tier — MAZBOOT, THEEK or KAMZOR, each carrying that tier measured out-of-sample win% and sample — unless the market is closed, the data did not arrive, or a named obstacle applies (news blackout, rollover, a feed the model never trained on). KAMZOR is a coin flip after payout, so the client greys it out and gives it no entry countdown. THEEK and MAZBOOT are TAYYAR RAHO pre-alerts, and the client then makes ONE scheduled phase=confirm call at candle close, which returns the final tier on the closed candle rather than an empty cancellation. Also returns a forex plan on any of seven timeframes (1m-4H) or the reason there is no plan, the news calendar state, real research backtest numbers, chart candles and the live log, which only ever holds THEEK and MAZBOOT confirmations.",
    request: z.object({
      symbol: z.enum(SYMBOLS).default("BTC-USD"),
      interval: z.enum(BINARY_INTERVALS).default("1m"),
      forexInterval: z.enum(TIMEFRAMES).default("15m"),
      phase: z.enum(["generate", "confirm"]).default("generate"),
      confirmCandleAt: z.string().max(40).optional(),
      key: z.string().max(64).default(""),
      deviceId: z.string().max(128).default(""),
    }),
    response: z.object({
      ok: z.boolean(),
      error: z.string().nullable(),
      data: getSignalResponse.nullable(),
    }),
    async handler(args): Promise<{ ok: boolean; error: string | null; data: GetSignalResponse | null }> {
      if (!adminKeyOk(args.key) && !(await memberKeyOk(args.key, args.deviceId, false))) {
        return { ok: false, error: "Key accept nahi hui — apni personal key se login karke dobara try karo.", data: null };
      }
      const intervalSec = TIMEFRAME_SEC[args.interval];
      try {
        const pair = await fetchPairAnalysis(args.symbol, args.interval);
        const { candles, a, signalCandle, forming, nowMs, forex } = pair;
        const binary = binaryStateFor({
          symbol: args.symbol, interval: args.interval, pair,
          phase: args.phase, confirmCandleAt: args.confirmCandleAt,
        });
        // The log must never take the signal down with it.
        let log: GetSignalResponse["log"] = [];
        let logStats: GetSignalResponse["logStats"] = { total: 0, wins: 0, losses: 0, pending: 0, winPct: null, winPct7d: null, n7d: 0, winPct30d: null, n30d: 0, losingStreak: 0 };
        try {
          await recordSignal(args.symbol, args.interval, intervalSec, candles, binary, nowMs);
          ({ log, logStats } = await loadLog(args.symbol, args.interval));
        } catch { /* signal phir bhi jayega, log khaali dikhega */ }

        const fxInterval = args.forexInterval;
        const fxCandles = await fetchCandlesFor(args.symbol, fxInterval).catch(() => [] as Candle[]);
        const fxNews = newsCheckForPair(pair.calendar, args.symbol, nowMs);
        const forexResult = fxCandles.length
          ? forexPlanFromCandles({
              symbol: args.symbol, interval: fxInterval, candles: fxCandles,
              intervalSec: TIMEFRAME_SEC[fxInterval], nowMs,
              newsBlock: fxNews.block, newsWarning: fxNews.warning,
            })
          : {
              interval: fxInterval, state: "NO_TRADE" as const, reasonCode: "structure_unclear" as const,
              reason: "Is timeframe ki candles nahi aayen — plan nahi ban sakta.", warnings: [],
              candleTime: null, plan: null, backtestNote: FOREX_BACKTEST_NOTES[fxInterval],
            };

        const chartEnd = Math.min(candles.length, a.closedCount + 1);
        const chartStart = Math.max(0, chartEnd - 90);
        const chartCandles = candles.slice(chartStart, chartEnd);
        const emaFastFull = a.ind.emaFast;
        const emaSlowFull = a.ind.emaSlow;
        const livePrice = forming?.c ?? signalCandle.c;
        const changePct = signalCandle.o !== 0 ? ((signalCandle.c - signalCandle.o) / signalCandle.o) * 100 : 0;
        const research = RESEARCH_BACKTEST[args.interval];
        const bt = forex ? research.forex : research.crypto;

        return {
          ok: true,
          error: null,
          data: {
            ok: true,
            symbol: args.symbol,
            kind: forex ? ("forex" as const) : ("crypto" as const),
            source: pair.source,
            priceDecimals: priceDecimals(args.symbol),
            stale: pair.stale,
            interval: args.interval,
            intervalSec,
            livePrice,
            prevClose: signalCandle.c,
            changePct: Math.round(changePct * 100) / 100,
            asOf: new Date(signalCandle.t).toISOString(),
            serverTime: new Date(nowMs).toISOString(),
            currentCandleEndsAt: forming ? new Date(forming.t + intervalSec * 1000).toISOString() : null,
            binary,
            forex: forexResult,
            scanner: a.scanner ? {
              direction: a.scanner.direction,
              strategies: a.scanner.strategies,
              strategyCount: a.scanner.strategyCount,
              checks: a.scanner.checks,
              note: "Ye checklist sirf dekhne ke liye hai. Backtest mein in strategies ka agree hona agli candle ki peshgoi nahi karta tha (49.3–49.6%, aur zyada strategies par aur bura), is liye signal in se nahi banta.",
            } : null,
            newsCalendar: {
              available: pair.calendar.available,
              source: pair.calendar.source,
              error: pair.calendar.error,
            },
            trend: a.trendLabel,
            rsi: a.rsiNow != null ? Math.round(a.rsiNow * 10) / 10 : null,
            poc: a.poc,
            support: a.levels.support,
            resistance: a.levels.resistance,
            supports: a.levels.supports,
            resistances: a.levels.resistances,
            zones: a.zones,
            priceZone: a.priceZone,
            hasForming: forming != null,
            backtest: {
              ...bt,
              scope: research.scope,
              outOfSampleWinPct: research.outOfSampleWinPct,
              v1WinPct: research.v1WinPct,
              breakevenNote: "Payout 80% ho to 55.6% win rate sirf barabar rehne ke liye chahiye, 85% par 54.1%, 90% par 52.6%. Upar wala number is se kam hai to is ka matlab hai ke lambi muddat mein paisa kam hoga — bot ye chhupayega nahi.",
            },
            candles: chartCandles.map((c) => ({ t: c.t, o: c.o, h: c.h, l: c.l, c: c.c })),
            emaFast: chartCandles.map((c) => {
              const idx = candles.indexOf(c);
              return idx < a.closedCount ? (emaFastFull[idx] ?? null) : null;
            }),
            emaSlow: chartCandles.map((c) => {
              const idx = candles.indexOf(c);
              return idx < a.closedCount ? (emaSlowFull[idx] ?? null) : null;
            }),
            log,
            logStats,
          },
        };
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : "Data load nahi hua. Dobara try karo.", data: null };
      }
    },
  }),

  scanPair: defineAction({
    description:
      "Scans ONE pair for the all-pairs scan using the identical generate-phase logic as getSignal, so the scan can never disagree with the signal screen. Every pair with data comes back with a direction, a tier and a rank, so the client can always show a ranking instead of an empty screen; closed and blocked pairs carry their reason, and DXY is marked infoOnly because it does not trade on the broker. Rank by rank alone — being first is not a recommendation when the best tier on offer is KAMZOR, and the client says so.",
    request: z.object({
      symbol: z.enum(SYMBOLS),
      interval: z.enum(BINARY_INTERVALS).default("1m"),
      key: z.string().max(64).default(""),
      deviceId: z.string().max(128).default(""),
    }),
    response: z.object({
      ok: z.boolean(),
      error: z.string().nullable(),
      data: z.object({
        symbol: z.string(),
        interval: z.string(),
        source: z.string(),
        stale: z.boolean(),
        binary: binaryOut,
        livePrice: z.number(),
        priceDecimals: z.number(),
        serverTime: z.string(),
        backtest: z.object({
          total: z.number(), wins: z.number(), losses: z.number(),
          ties: z.number(), winPct: z.number(), scope: z.string(),
        }),
      }).nullable(),
    }),
    async handler(args) {
      if (!adminKeyOk(args.key) && !(await memberKeyOk(args.key, args.deviceId, false))) {
        return { ok: false, error: "Key accept nahi hui — apni personal key se login karke dobara try karo.", data: null };
      }
      try {
        const pair = await fetchPairAnalysis(args.symbol, args.interval);
        const binary = binaryStateFor({ symbol: args.symbol, interval: args.interval, pair, phase: "generate" });
        const research = RESEARCH_BACKTEST[args.interval];
        return {
          ok: true,
          error: null,
          data: {
            symbol: args.symbol,
            interval: args.interval,
            source: pair.source,
            stale: pair.stale,
            binary,
            livePrice: pair.forming?.c ?? pair.signalCandle.c,
            priceDecimals: priceDecimals(args.symbol),
            serverTime: new Date(pair.nowMs).toISOString(),
            backtest: { ...(pair.forex ? research.forex : research.crypto), scope: research.scope },
          },
        };
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : "Data load nahi hua. Dobara try karo.", data: null };
      }
    },
  }),

  getOtcSignal: defineAction({
    description:
      "OTC signal from real broker candles the backend fetches itself (OTCharts Quotex book, server/src/otc-feed.ts) — the member taps nothing in by hand any more. One GENERATE, one request: the client never polls this, because the feed has a request quota and a polling panel would burn it. Without OTCHARTS_API_KEY the answer is NOT_CONNECTED with a plain professional line and no invented signal. A pair the broker has closed (open === false), a stale feed, or a gap in the last ten closed candles also means no direction, because the price may still be moving on a book nobody can trade. The reading itself is the untested fade/pattern set in otc-strategies.ts, so no win percentage and no confidence number ever goes out with it — live-market percentages would be a different claim that nobody has tested on OTC.",
    request: z.object({
      pair: z.string().max(40).default("EUR/USD OTC"),
      interval: z.enum(OTC_TIMEFRAMES).default("1m"),
      key: z.string().max(64).default(""),
      deviceId: z.string().max(128).default(""),
    }),
    response: z.object({
      ok: z.boolean(),
      error: z.string().nullable(),
      data: z.object({
        pair: z.string(),
        interval: z.string(),
        intervalSec: z.number(),
        state: z.enum(["SIGNAL", "NO_SETUP", "CLOSED", "NOT_CONNECTED", "ERROR"]),
        code: z.string().nullable(),
        message: z.string().nullable(),
        detail: z.string().nullable(),
        retryable: z.boolean(),
        direction: z.enum(["BUY", "SELL"]).nullable(),
        // Chalti candle par parha gaya hai, to band honay par badal sakta hai.
        provisional: z.boolean(),
        entryAt: z.string().nullable(),
        candleTime: z.string().nullable(),
        price: z.number().nullable(),
        priceDecimals: z.number(),
        payout: z.number().nullable(),
        source: z.string().nullable(),
        candleCount: z.number(),
        gaps: z.object({ runs: z.number(), missingBars: z.number() }).nullable(),
        fired: z.array(z.object({
          name: z.string(), direction: z.enum(["BUY", "SELL"]), reason: z.string(),
        })),
        candles: z.array(candleOut),
        note: z.string(),
      }).nullable(),
    }),
    async handler(args) {
      if (!adminKeyOk(args.key) && !(await memberKeyOk(args.key, args.deviceId, false))) {
        return { ok: false, error: "Key accept nahi hui — apni personal key se login karke dobara try karo.", data: null };
      }
      const interval: OtcTimeframe = args.interval;
      const intervalSec = TIMEFRAME_SEC[interval];
      const known = OTC_PAIRS.find((x) => x.id === args.pair);
      // Har jawab ke saath jaati hai. OTC ka apna test abhi hua hi nahi,
      // kyunke asal candles hamare paas theen hi nahi, to koi percentage
      // yahan se nahi jayega.
      const note =
        "OTC par koi Win% nahi dikhaya jata, kyunke in tareeqon ka asal OTC candles par test abhi hua hi nahi hai. Live market ke numbers yahan lagana jhoot hoga — OTC broker ki apni banayi hui qeemat hai. Data aatay hi pehle in ka test hoga, phir number aayega.";
      const base = {
        pair: args.pair, interval, intervalSec,
        code: null as string | null, message: null as string | null,
        detail: null as string | null, retryable: false,
        direction: null as "BUY" | "SELL" | null, provisional: false,
        entryAt: null as string | null, candleTime: null as string | null,
        price: null as number | null, priceDecimals: known?.decimals ?? 5,
        payout: null as number | null, source: null as string | null,
        candleCount: 0, gaps: null as { runs: number; missingBars: number } | null,
        fired: [] as { name: string; direction: "BUY" | "SELL"; reason: string }[],
        candles: [] as { t: number; o: number; h: number; l: number; c: number }[],
        note,
      };

      if (!otcFeedConfigured()) {
        return {
          ok: true, error: null,
          data: {
            ...base, state: "NOT_CONNECTED" as const, code: "no_key",
            message: "OTC feed abhi connect nahi hai. Candles aatay hi ye panel khud signal dena shuru kar dega — tab tak yahan koi banaya hua signal nahi dikhaya jayega.",
            detail: "OTCharts ki API key Netlify mein OTCHARTS_API_KEY ke naam se daalni hai. Free tier par mahinay ki 200 requests hain aur paanch instruments, to members ke liye API Lite ($15/mahina) chahiye hoga.",
          },
        };
      }

      const r = await fetchOtcCandles({ pair: args.pair, timeframe: interval });
      if (!r.ok) {
        return {
          ok: true, error: null,
          data: {
            ...base,
            state: r.code === "no_key" ? ("NOT_CONNECTED" as const) : ("ERROR" as const),
            code: r.code, message: r.message, retryable: r.retryable,
            detail: r.serverError,
          },
        };
      }

      const chart = r.candles.slice(-60).map((c) => ({ t: c.t, o: c.o, h: c.h, l: c.l, c: c.c }));
      const last = r.candles[r.candles.length - 1];
      const filled = {
        ...base, pair: r.pair.id, priceDecimals: r.pair.decimals,
        price: last?.c ?? null, payout: r.payout, source: r.source,
        candleCount: r.candles.length, gaps: r.gaps, candles: chart,
        candleTime: last ? new Date(last.t).toISOString() : null,
      };

      // Hafta ke dinon mein Quotex baray pairs ke OTC version band kar deta
      // hai, lekin qeemat phir bhi chalti rehti hai jo koi trade nahi kar
      // sakta. false ho to signal bilkul nahi.
      if (r.open === false)
        return { ok: true, error: null, data: { ...filled, state: "CLOSED" as const, code: "pair_closed",
          message: `${r.pair.id} is waqt broker par band hai. Qeemat phir bhi chal rahi hoti hai, lekin us par trade nahi lagti, is liye bot signal nahi dega. Doosra pair chuno, ya weekend ka intezar karo.` } };
      if (r.stale)
        return { ok: true, error: null, data: { ...filled, state: "ERROR" as const, code: "stale", retryable: true,
          message: "OTC feed purani hai — aakhri candle kaafi pehle ki hai. Purani candle par signal dena andaza hai. Thori dair baad dobara try karo." } };
      if (r.closed.length < 30)
        return { ok: true, error: null, data: { ...filled, state: "ERROR" as const, code: "few_candles", retryable: true,
          message: `Is pair ki sirf ${r.closed.length} band candles aayen — indicators ke liye kaafi nahi hain. Doosra pair ya chhota timeframe try karo.` } };
      // Tareeqay aakhri candles ko lagataar maan kar chaltay hain. Aakhri das
      // band candles mein khaali jagah ho to "pichli candle" asal mein pichli
      // hai hi nahi, aur breakout walay rule ko wohi shakal dhoka deti hai.
      const recent = r.closed.slice(-10);
      const gapRecent = recent.some((c, i) => i > 0 && c.t - (recent[i - 1]?.t ?? c.t) !== intervalSec * 1000)
        || (r.forming != null && r.closed[r.closed.length - 1]?.t !== r.forming.t - intervalSec * 1000);
      if (gapRecent)
        return { ok: true, error: null, data: { ...filled, state: "ERROR" as const, code: "gaps", retryable: true,
          message: "Feed ki aakhri candles mein khaali jagah hai, to pichli candle asal mein pichli hai hi nahi. Aisi series par signal nahi banega — thori dair baad dobara try karo, ya doosra pair lo.",
          detail: `Poori series mein gaps: ${r.gaps.runs} jagah, ${r.gaps.missingBars} candles ghayab.` } };

      // Chalti candle samet parho, jaisay binary panel karta hai. Sirf band
      // candles parho to entry wali candle pehle se chal rahi hoti hai aur
      // GENERATE aksar "der ho gayi" hi kehta. Is ki qeemat ye hai ke jawab
      // provisional hai, aur screen ye kehti hai.
      const series = r.forming ? [...r.closed, r.forming] : r.closed;
      const reading = otcFadeReading(series);
      const entryMs = (series[series.length - 1]?.t ?? Date.now()) + intervalSec * 1000;
      const fired = reading.fired.map((f) => ({ name: f.name, direction: f.direction, reason: f.reason }));
      if (!reading.direction)
        return { ok: true, error: null, data: { ...filled, state: "NO_SETUP" as const, fired,
          provisional: r.forming != null, entryAt: new Date(entryMs).toISOString(),
          message: fired.length
            ? "Tareeqay dono taraf hain aur koi taraf saaf nahi jeeti, is liye bot direction nahi bana raha. Agli candle par dobara dekho, ya doosra pair lo."
            : "Is candle par koi setup nahi bana. Zabardasti ki direction yahan nahi milay gi — agli candle par dobara dekho." } };

      return {
        ok: true, error: null,
        data: {
          ...filled, state: "SIGNAL" as const, direction: reading.direction, fired,
          provisional: r.forming != null, entryAt: new Date(entryMs).toISOString(),
          detail: r.gaps.missingBars
            ? `Purani series mein ${r.gaps.missingBars} candles ghayab hain (${r.gaps.runs} jagah), lekin aakhri das band candles lagataar hain.`
            : null,
        },
      };
    },
  }),

  getNews: defineAction({
    description:
      "Economic calendar for the news panel: events with ISO time (the UI shows PKT), currency, affected pairs from the bot's 21, impact, forecast/previous/actual and a countdown. High and medium events inside the signal window carry BOTH signals together for their main pairs — the news candle itself (binary 1m+5m and a wide-SL forex plan, labelled as the risky estimate it is) and the candle after it (surprise plus first-candle shape, the stronger one). If both free feeds are down this returns available=false with the reason; news is never invented.",
    request: z.object({
      days: z.number().int().min(1).max(7).default(7),
      signalsWithinHours: z.number().min(0).max(96).default(48),
      includeLow: z.boolean().default(false),
      key: z.string().max(64).default(""),
      deviceId: z.string().max(128).default(""),
    }),
    response: z.object({
      ok: z.boolean(),
      error: z.string().nullable(),
      data: z.object({
        available: z.boolean(),
        source: z.string().nullable(),
        hasActuals: z.boolean(),
        serverTime: z.string(),
        blackoutExplanation: z.string(),
        actualLagNote: z.string(),
        events: z.array(newsEventOut),
      }).nullable(),
    }),
    async handler(args) {
      if (!adminKeyOk(args.key) && !(await memberKeyOk(args.key, args.deviceId, false))) {
        return { ok: false, error: "Key accept nahi hui — apni personal key se login karke dobara try karo.", data: null };
      }
      const nowMs = Date.now();
      const calendar = await fetchCalendar();
      const shell = {
        available: calendar.available,
        source: calendar.source,
        hasActuals: calendar.hasActuals,
        serverTime: new Date(nowMs).toISOString(),
        blackoutExplanation: "Aam signal panel high-impact news ke 10 minute pehle se 10 minute baad tak trade nahi deta. Ye news panel jaan boojh kar alag hai: yahan risk tum khud le rahe ho, is liye size chhota rakho.",
        actualLagNote: calendar.hasActuals
          ? "Free feed mein actual release ke chand minute baad aata hai. Tab tak agli candle wala signal sirf candle par hota hai, aur field mein ye likha hota hai."
          : "Abhi jo feed chal rahi hai us mein actual hota hi nahi hai, is liye surprise wala hissa nahi ban sakta. Candle wala signal phir bhi milta hai.",
      };
      if (!calendar.available) return { ok: true, error: calendar.error, data: { ...shell, events: [] } };

      const horizon = nowMs + args.days * 86400000;
      const events = calendar.events
        .filter((e) => e.timeMs <= horizon && e.timeMs >= nowMs - 6 * 3600000)
        .filter((e) => args.includeLow || e.impact !== "low")
        .sort((a, b) => a.timeMs - b.timeMs);
      const cache: CandleCache = new Map();
      const out = [];
      for (const e of events) {
        const mainPairs = MAIN_NEWS_PAIRS[e.currency] ?? [];
        const wantsSignals = e.impact !== "low"
          && Math.abs(e.timeMs - nowMs) <= args.signalsWithinHours * 3600000;
        const signals = wantsSignals
          ? await Promise.all(mainPairs.map((s) => newsPairSignals(e, s, nowMs, cache).catch(() => null)))
          : [];
        out.push({
          id: e.id, title: e.title, currency: e.currency, impact: e.impact,
          time: new Date(e.timeMs).toISOString(),
          secondsUntil: Math.round((e.timeMs - nowMs) / 1000),
          forecast: e.forecast, previous: e.previous, actual: e.actual,
          released: e.timeMs <= nowMs,
          ruleNote: eventRule(e.title).note,
          affectedPairs: SYMBOLS.filter((s) => (PAIR_CURRENCIES[s] ?? []).includes(e.currency) || NEWS_IMPACT_ASSETS.includes(s as SymbolId)),
          mainPairs: [...mainPairs],
          blackoutNote: e.impact === "high"
            ? "High impact: aam panel is ke 10 minute pehle se 10 minute baad tak is currency ke pairs par NO TRADE dega."
            : e.impact === "medium" ? "Medium: aam panel sirf warning dega, trade nahi rokega." : "Low: aam panel par asar nahi.",
          signals: signals.filter((s): s is NewsPairSignals => s != null),
        });
      }
      // High impact first within the same day is a UI choice; the server
      // sends true time order plus secondsUntil so the UI can group honestly.
      return { ok: true, error: null, data: { ...shell, events: out } };
    },
  }),

  getNewsSignal: defineAction({
    description:
      "Refreshes ONE event and ONE pair — use it after a release, when the actual may just have landed. Forces a calendar refresh if the event has passed and the actual is still missing, then returns the news-candle and next-candle signals together (binary 1m+5m and forex for each).",
    request: z.object({
      eventId: z.string().min(1).max(300),
      symbol: z.enum(SYMBOLS),
      key: z.string().max(64).default(""),
      deviceId: z.string().max(128).default(""),
    }),
    response: z.object({
      ok: z.boolean(),
      error: z.string().nullable(),
      data: z.object({
        event: newsEventOut,
        serverTime: z.string(),
        actualLagNote: z.string(),
      }).nullable(),
    }),
    async handler(args) {
      if (!adminKeyOk(args.key) && !(await memberKeyOk(args.key, args.deviceId, false))) {
        return { ok: false, error: "Key accept nahi hui — apni personal key se login karke dobara try karo.", data: null };
      }
      let calendar = await fetchCalendar();
      let event = calendar.events.find((e) => e.id === args.eventId);
      const nowMs = Date.now();
      if (event && event.timeMs <= nowMs && !event.actual && calendar.hasActuals) {
        calendar = await fetchCalendar(true);
        event = calendar.events.find((e) => e.id === args.eventId) ?? event;
      }
      if (!calendar.available) return { ok: false, error: calendar.error, data: null };
      if (!event) return { ok: false, error: "Ye event calendar mein ab nahi hai (feed sirf 6 ghante peeche tak rakhti hai).", data: null };
      const signals = await newsPairSignals(event, args.symbol, nowMs, new Map());
      return {
        ok: true,
        error: null,
        data: {
          serverTime: new Date(nowMs).toISOString(),
          actualLagNote: event.actual
            ? "Actual aa chuka hai."
            : "Actual abhi feed mein nahi aaya — free feed minutes peeche rehti hai. Candle wala signal mil raha hai; thori dair baad dobara check karo.",
          event: {
            id: event.id, title: event.title, currency: event.currency, impact: event.impact,
            time: new Date(event.timeMs).toISOString(),
            secondsUntil: Math.round((event.timeMs - nowMs) / 1000),
            forecast: event.forecast, previous: event.previous, actual: event.actual,
            released: event.timeMs <= nowMs,
            ruleNote: eventRule(event.title).note,
            affectedPairs: SYMBOLS.filter((s) => (PAIR_CURRENCIES[s] ?? []).includes(event.currency) || NEWS_IMPACT_ASSETS.includes(s as SymbolId)),
            mainPairs: [...(MAIN_NEWS_PAIRS[event.currency] ?? [])],
            blackoutNote: event.impact === "high"
              ? "High impact: aam panel is ke 10 minute pehle se 10 minute baad tak NO TRADE dega."
              : "Aam panel is par trade nahi rokta.",
            signals: [signals],
          },
        },
      };
    },
  }),
};

/** Backtest/fixture access only — the Netlify route exposes Actions, not this. */
export const __internalsForBacktest = { newsPairSignals, decideBinary, exhaustionAt, surpriseOf, eventRule, parseNewsValue, SIGNAL_RULES, assessMl, RESEARCH_BACKTEST, fetchCandlesFor, fetchCandlesWithSource, forexPlanFromCandles, TIMEFRAMES, TIMEFRAME_SEC, FOREX_BACKTEST_NOTES };
