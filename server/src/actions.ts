// Actions for the Live Trading Signal Bot.
//
// Data sources (both public, no key; the UI names the source per pair):
//   - Crypto (BTC/ETH/SOL): Coinbase Exchange public API. Binance's public
//     API is geo-blocked from this runtime (verified during the build).
//   - Forex pairs: Yahoo Finance chart API (e.g. EURUSD=X) — real live
//     interbank-market candles. LIVE pairs only: no OTC pairs or prices
//     anywhere (the user explicitly rejected OTC).
//
// Analysis (all on CLOSED candles only, so a printed signal never repaints):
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

async function fetchCandles(symbol: CryptoId, granularity: number): Promise<Candle[]> {
  const url = `https://api.exchange.coinbase.com/products/${symbol}/candles?granularity=${granularity}`;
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
// Yahoo Finance fetch (live forex candles)
// ---------------------------------------------------------------------------

async function fetchYahooCandles(ticker: string, interval: string, intervalSec: number): Promise<Candle[]> {
  const range = interval === "1m" ? "2d" : interval === "60m" ? "1mo" : "5d";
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
        indicators?: { quote?: Array<{ open?: (number | null)[]; high?: (number | null)[]; low?: (number | null)[]; close?: (number | null)[]; volume?: (number | null)[] }> };
      }> | null;
    };
  };
  const result = raw.chart?.result?.[0];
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
    byTime.set(t, { t, o, h, l, c, v: quote.volume?.[i] ?? 0 });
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
  // Keep the newest ~320, matching the Coinbase history depth and backtest copy.
  return sorted.slice(-320);
}

// ---------------------------------------------------------------------------
// Shared analysis pipeline
// ---------------------------------------------------------------------------

type Analysis = {
  candles: Candle[];
  closedCount: number; // candles[0 .. closedCount-1] are closed
  verdict: SignalVerdict;
  signalIndex: number;
  levels: ReturnType<typeof nearestLevels>;
  zones: { demand: Zone[]; supply: Zone[] };
  priceZone: "demand" | "supply" | "none";
  backtest: { total: number; wins: number; losses: number; winPct: number | null };
  rsiNow: number | null;
  trendLabel: "UP" | "DOWN" | "SIDEWAYS";
  poc: number | null;
  forexPlan: ForexPlan;
};

/**
 * Forex mode ka trade plan: Entry, Stop Loss, Take Profit, R:R aur pips.
 * Base ATR(14) hai — SL entry se 1x ATR, TP entry se 2x ATR (R:R 1:2, chart
 * wale Sweep & Reversal Zones ki R/R 2 setting jaisa). Phir nearest
 * Support/Resistance (aur Buyer/Seller zone kinare) dekhe jate hain: ATR
 * wala SL kisi level ke bohat qareeb ho to SL us level ke thoda paar rakha
 * jata hai, aur TP agle S/R level par rakha jata hai jab wo level munasib
 * doori par ho. SL hamesha entry ke loss wali side, TP profit wali side.
 */
type ForexPlan = {
  entry: number;
  stopLoss: number;
  takeProfit: number;
  atr: number;
  rr: number; // reward / risk, masalan 2 matlab R:R 1:2
  slPips: number;
  tpPips: number;
  slBasis: string;
  tpBasis: string;
};

function forexPlanFor(
  symbol: SymbolId,
  direction: "BUY" | "SELL",
  entry: number,
  atr: number,
  levels: { supports: number[]; resistances: number[] },
  zones: { demand: Zone[]; supply: Zone[] },
): ForexPlan {
  const buy = direction === "BUY";
  const sign = buy ? 1 : -1;
  const safeAtr = atr > 0 ? atr : Math.abs(entry) * 0.001 || 0.0001;
  let slDist = safeAtr; // 1x ATR
  let tpDist = safeAtr * 2; // 2x ATR — R:R 1:2
  let slBasis = "ATR(14) x1";
  let tpBasis = "ATR(14) x2 · R:R 1:2";

  // Loss wali side ke levels: BUY par supports + demand zone ke neeche
  // kinare; SELL par resistances + supply zone ke upar kinare.
  const lossLevels = buy
    ? [...levels.supports, ...zones.demand.map((z) => z.bottom)].filter((l) => l < entry)
    : [...levels.resistances, ...zones.supply.map((z) => z.top)].filter((l) => l > entry);
  const nearestLoss = lossLevels.sort((a, b) => Math.abs(a - entry) - Math.abs(b - entry))[0];
  if (nearestLoss != null) {
    const levelDist = Math.abs(entry - nearestLoss);
    // ATR wala SL level ke bohat qareeb hai (0.3 ATR ke andar) — SL ko level
    // ke thoda paar (0.1 ATR buffer) rakho taake level ka chhota sa poke
    // trade band na kare.
    if (Math.abs(levelDist - slDist) <= safeAtr * 0.3) {
      slDist = levelDist + safeAtr * 0.1;
      slBasis = buy ? "Support level ke paar (ATR base)" : "Resistance level ke paar (ATR base)";
    }
  }

  // Profit wali side ka agla level: BUY par resistance, SELL par support.
  const profitLevels = buy
    ? [...levels.resistances, ...zones.supply.map((z) => z.bottom)].filter((l) => l > entry)
    : [...levels.supports, ...zones.demand.map((z) => z.top)].filter((l) => l < entry);
  const nearestProfit = profitLevels.sort((a, b) => Math.abs(a - entry) - Math.abs(b - entry))[0];
  if (nearestProfit != null) {
    const levelDist = Math.abs(nearestProfit - entry);
    if (levelDist < tpDist && levelDist >= slDist * 1.3) {
      // Agla S/R level TP se pehle hai lekin R:R phir bhi theek hai — TP
      // level se thoda pehle rakho.
      tpDist = levelDist - safeAtr * 0.05;
      tpBasis = buy ? "Agli Resistance par" : "Agli Support par";
    } else if (levelDist >= tpDist && levelDist <= tpDist + safeAtr * 0.3) {
      // Level ATR TP ke bilkul qareeb aage hai — TP wahi level rakho.
      tpDist = levelDist;
      tpBasis = buy ? "Agli Resistance par" : "Agli Support par";
    }
  }

  const pip = pipSize(symbol);
  return {
    entry,
    stopLoss: entry - sign * slDist,
    takeProfit: entry + sign * tpDist,
    atr: safeAtr,
    rr: Math.round((tpDist / slDist) * 100) / 100,
    slPips: Math.round((slDist / pip) * 10) / 10,
    tpPips: Math.round((tpDist / pip) * 10) / 10,
    slBasis,
    tpBasis,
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

function analyze(symbol: SymbolId, candles: Candle[], intervalSec: number, nowMs: number, htfs: HtfSeries[]): Analysis {
  // A candle is closed when its close time is <= now.
  let closedCount = 0;
  for (const cd of candles) {
    if (cd.t + intervalSec * 1000 <= nowMs) closedCount++;
    else break;
  }
  if (closedCount < 60) throw new Error("Analysis ke liye candles kam hain. Dobara try karo.");
  const ind = computeIndicators(candles.slice(0, closedCount));
  const signalIndex = closedCount - 1;
  const verdict = signalAt(candles, ind, signalIndex, intervalSec, htfs);
  if (!verdict) throw new Error("Indicators tayyar nahi hue. Dobara try karo.");

  // Backtest: replay the SAME on-demand signal logic over history; a signal
  // at bar i is judged by bar i+1. Tie (agli candle bilkul barabar band ho)
  // na win hai na loss — wo count hi nahi hoti. Yehi asli Win % hai jo UI
  // dikhata hai.
  let total = 0;
  let wins = 0;
  for (let i = 55; i < closedCount - 1; i++) {
    const v = signalAt(candles, ind, i, intervalSec, htfs);
    if (!v) continue;
    const cur = candles[i];
    const nxt = candles[i + 1];
    if (!cur || !nxt || nxt.c === cur.c) continue;
    total++;
    const won = v.direction === "BUY" ? nxt.c > cur.c : nxt.c < cur.c;
    if (won) wins++;
  }

  const last = candles[signalIndex];
  const levels = nearestLevels(candles, signalIndex, last?.c ?? 0);
  const zoneInfo = sdZones(candles, signalIndex, last?.c ?? 0);
  const ef = ind.emaFast[signalIndex];
  const es = ind.emaSlow[signalIndex];
  const et = ind.emaTrend[signalIndex];
  const trendLabel: Analysis["trendLabel"] =
    ef != null && es != null && et != null && last
      ? ef > es && last.c > et
        ? "UP"
        : ef < es && last.c < et
          ? "DOWN"
          : "SIDEWAYS"
      : "SIDEWAYS";

  return {
    candles,
    closedCount,
    verdict,
    signalIndex,
    levels,
    zones: { demand: zoneInfo.demand, supply: zoneInfo.supply },
    priceZone: zoneInfo.priceZone,
    backtest: {
      total,
      wins,
      losses: total - wins,
      winPct: total > 0 ? Math.round((wins / total) * 1000) / 10 : null,
    },
    rsiNow: ind.rsi[signalIndex] ?? null,
    trendLabel,
    poc: pocProxy(candles, closedCount),
    forexPlan: forexPlanFor(
      symbol,
      verdict.direction,
      last?.c ?? 0,
      atrSeries(candles.slice(0, closedCount), 14)[signalIndex] ?? ind.atr[signalIndex] ?? 0,
      levels,
      zoneInfo,
    ),
  };
}

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

const candleOut = z.object({
  t: z.number(),
  o: z.number(),
  h: z.number(),
  l: z.number(),
  c: z.number(),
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
  entryAt: z.string(),
  nextCandleAt: z.string(),
  signal: z.object({
    direction: z.enum(["BUY", "SELL"]),
    strength: z.enum(["kamzor", "medium", "mazboot"]),
    strategies: z.array(z.string()),
    strategyCount: z.number(),
    htfAgree: z.number(),
    htfTotal: z.number(),
    entryPrice: z.number(),
    candleTime: z.string(),
    checks: z.array(z.object({ label: z.string(), state: z.enum(["buy", "sell", "neutral"]) })),
  }),
  forexPlan: z.object({
    entry: z.number(),
    stopLoss: z.number(),
    takeProfit: z.number(),
    atr: z.number(),
    rr: z.number(),
    slPips: z.number(),
    tpPips: z.number(),
    slBasis: z.string(),
    tpBasis: z.string(),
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
    winPct: z.number().nullable(),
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
  }),
});

type GetSignalResponse = z.infer<typeof getSignalResponse>;

async function loadLog(symbol: string, interval: string) {
  const db = getDb();
  const rows = await db
    .select()
    .from(schema.signalLog)
    .where(and(eq(schema.signalLog.symbol, symbol), eq(schema.signalLog.interval, interval)))
    .orderBy(desc(schema.signalLog.candleTime))
    .limit(30);
  const decided = rows.filter((r) => r.outcome !== "pending");
  const wins = decided.filter((r) => r.outcome === "win").length;
  return {
    log: rows.map((r) => ({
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
  if (symbol === "XAU/USD") return "Yahoo Finance · Gold (GC=F)";
  if (symbol === "XAG/USD") return "Yahoo Finance · Silver (SI=F)";
  if (symbol === "DXY") return "Yahoo Finance · DXY (DX-Y.NYB)";
  return isForex(symbol) ? "Yahoo Finance" : "Coinbase";
}

type PairAnalysis = {
  candles: Candle[];
  a: Analysis;
  nowMs: number;
  signalCandle: Candle;
  forming: Candle | undefined;
  stale: boolean;
  forex: boolean;
  source: string;
};

async function fetchPairAnalysis(symbol: SymbolId, interval: "1m" | "5m"): Promise<PairAnalysis> {
  const intervalSec = interval === "1m" ? 60 : 300;
  const granularity = intervalSec as 60 | 300;
  const forexId: ForexId | null = isForex(symbol) ? symbol : null;
  const candles = forexId
    ? await fetchYahooCandles(FOREX_TICKERS[forexId], interval, intervalSec)
    : await fetchCandles(symbol as CryptoId, granularity);
  const nowMs = Date.now();

  // Multi-timeframe trend series: 1m signal ke liye 5m + 15m, 5m ke liye
  // 15m + 1h.
  const htfSpec: { label: string; yahoo: string; coinbase: 300 | 900 | 3600; sec: number }[] =
    interval === "1m"
      ? [
          { label: "5m", yahoo: "5m", coinbase: 300, sec: 300 },
          { label: "15m", yahoo: "15m", coinbase: 900, sec: 900 },
        ]
      : [
          { label: "15m", yahoo: "15m", coinbase: 900, sec: 900 },
          { label: "1h", yahoo: "60m", coinbase: 3600, sec: 3600 },
        ];
  const htfs: HtfSeries[] = [];
  for (const spec of htfSpec) {
    const htfCandles = forexId
      ? await fetchYahooCandles(FOREX_TICKERS[forexId], spec.yahoo, spec.sec)
      : await fetchCandles(symbol as CryptoId, spec.coinbase);
    htfs.push(htfSeriesFrom(spec.label, htfCandles, spec.sec, nowMs));
  }

  const a = analyze(symbol, candles, intervalSec, nowMs, htfs);
  const signalCandle = candles[a.signalIndex];
  if (!signalCandle) throw new Error("Signal candle nahi mili. Dobara try karo.");
  const forming = candles[a.closedCount];
  const lastCandle = candles[candles.length - 1];
  // Forex market closes on weekends: if the newest candle is several
  // intervals old, the feed is stale and the UI must say so.
  const stale = lastCandle ? nowMs - lastCandle.t > intervalSec * 1000 * 3 : false;
  return { candles, a, nowMs, signalCandle, forming, stale, forex: forexId != null, source: sourceLabel(symbol) };
}

/**
 * Signal ko live log mein record karo (ek band candle par ek hi dafa),
 * purane pending signals ka WIN/LOSS settle karo, aur log ko aakhri 200
 * rows tak rakho. Scan ke natije bhi yehi se log mein save hote hain.
 */
async function recordSignal(
  symbol: SymbolId,
  interval: "1m" | "5m",
  intervalSec: number,
  candles: Candle[],
  a: Analysis,
  nowMs: number,
): Promise<void> {
  const signalCandle = candles[a.signalIndex];
  if (!signalCandle) return;
  const db = getDb();
  await db
    .insert(schema.signalLog)
    .values({
      symbol,
      interval,
      candleTime: signalCandle.t,
      direction: a.verdict.direction,
      entryPrice: signalCandle.c,
      // Stored value = kitni strategies se signal bana (taqat ka asal number).
      confidence: a.verdict.strategyCount,
      outcome: "pending",
    })
    .onConflictDoNothing();

  const pending = await db
    .select()
    .from(schema.signalLog)
    .where(
      and(
        eq(schema.signalLog.symbol, symbol),
        eq(schema.signalLog.interval, interval),
        eq(schema.signalLog.outcome, "pending"),
      ),
    )
    .limit(50);
  const byTime = new Map(candles.map((c) => [c.t, c]));
  for (const row of pending) {
    const sig = byTime.get(row.candleTime);
    if (!sig) continue;
    // Judge by the first following candle that actually moved (a flat tie
    // candle is neither win nor loss); scan up to 3 candles ahead.
    let won: boolean | null = null;
    for (let k = 1; k <= 3; k++) {
      const nxt = byTime.get(row.candleTime + k * intervalSec * 1000);
      if (!nxt) break;
      if (nxt.t + intervalSec * 1000 > nowMs) break; // not closed yet
      if (nxt.c === sig.c) continue;
      won = row.direction === "BUY" ? nxt.c > sig.c : nxt.c < sig.c;
      break;
    }
    if (won == null) continue;
    await db
      .update(schema.signalLog)
      .set({ outcome: won ? "win" : "loss" })
      .where(eq(schema.signalLog.id, row.id));
  }

  const all = await db
    .select({ id: schema.signalLog.id })
    .from(schema.signalLog)
    .where(and(eq(schema.signalLog.symbol, symbol), eq(schema.signalLog.interval, interval)))
    .orderBy(desc(schema.signalLog.candleTime));
  if (all.length > 200) {
    for (const extra of all.slice(200)) {
      await db.delete(schema.signalLog).where(eq(schema.signalLog.id, extra.id));
    }
  }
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
      "Fetches live candles for the chosen pair and 1m/5m interval (Coinbase for BTC/ETH/SOL, Yahoo Finance for live forex pairs — no OTC), runs the multi-strategy scanner (EMA Trend, RSI Bounce, Supertrend Flip, S/R Bounce, Order Block/FVG, Engulfing, MACD Cross, Bollinger Bounce, Supply/Demand Zone, Early Binary EMA+RSI, Stochastic+RSI Reversal, ICT MSS/BOS, Liquidity Sweep Reversal — from the user's TradingView chart indicators — plus backtest-derived Rejection Wick + Reversal, FVG/OB Rejection with extra buy-side weight, a Sweep-and-Fail Guard that blocks reversal signals at already-broken levels, and MSS Confirmation; closed candles only, no repaint) plus multi-timeframe trend on demand, and returns an always-BUY-or-SELL signal naming the strategies that fired, its strength (1 strategy = kamzor, 2 = theek, 3+ = mazboot), next-candle entry time, real backtest win rate, chart candles with supply/demand (buyer/seller) zones and a forming-candle flag, and the live signal log.",
    request: z.object({
      symbol: z.enum(SYMBOLS).default("BTC-USD"),
      interval: z.enum(["1m", "5m"]).default("1m"),
      key: z.string().max(64).default(""),
      deviceId: z.string().max(128).default(""),
    }),
    response: z.object({
      ok: z.boolean(),
      error: z.string().nullable(),
      data: getSignalResponse.nullable(),
    }),
    async handler(args): Promise<{ ok: boolean; error: string | null; data: GetSignalResponse | null }> {
      // Key gate: signals admin key se bhi milte hain (bot admin ke liye bhi
      // khulta hai) aur member key + usi ke bandhe hue device se bhi.
      // Ghalat/revoked/doosre-device par generic error.
      if (!adminKeyOk(args.key) && !(await memberKeyOk(args.key, args.deviceId, false))) {
        return { ok: false, error: "Key accept nahi hui — apni personal key se login karke dobara try karo.", data: null };
      }
      const intervalSec = args.interval === "1m" ? 60 : 300;
      try {
        const pair = await fetchPairAnalysis(args.symbol, args.interval);
        const { candles, a, signalCandle, forming, nowMs, forex } = pair;
        await recordSignal(args.symbol, args.interval, intervalSec, candles, a, nowMs);

        const { log, logStats } = await loadLog(args.symbol, args.interval);

        // Chart payload: last 90 candles up to and including the forming one.
        const chartEnd = Math.min(candles.length, a.closedCount + 1);
        const chartStart = Math.max(0, chartEnd - 90);
        const chartCandles = candles.slice(chartStart, chartEnd);
        const closes = candles.map((c) => c.c);
        const emaFastFull = emaSeries(closes.slice(0, a.closedCount), 9);
        const emaSlowFull = emaSeries(closes.slice(0, a.closedCount), 21);

        const livePrice = forming?.c ?? signalCandle.c;
        const changePct = signalCandle.o !== 0 ? ((signalCandle.c - signalCandle.o) / signalCandle.o) * 100 : 0;
        const entryAt = signalCandle.t + intervalSec * 1000; // open of the forming (entry) candle
        const nextCandleAt = signalCandle.t + intervalSec * 2 * 1000; // close of the forming candle
        const stale = pair.stale;

        return {
          ok: true,
          error: null,
          data: {
            ok: true,
            symbol: args.symbol,
            kind: forex ? ("forex" as const) : ("crypto" as const),
            source: pair.source,
            priceDecimals: priceDecimals(args.symbol),
            stale,
            interval: args.interval,
            intervalSec,
            livePrice,
            prevClose: signalCandle.c,
            changePct: Math.round(changePct * 100) / 100,
            asOf: new Date(signalCandle.t).toISOString(),
            entryAt: new Date(entryAt).toISOString(),
            nextCandleAt: new Date(nextCandleAt).toISOString(),
            signal: {
              direction: a.verdict.direction,
              strength: a.verdict.strength,
              strategies: a.verdict.strategies,
              strategyCount: a.verdict.strategyCount,
              htfAgree: a.verdict.htfAgree,
              htfTotal: a.verdict.htfTotal,
              entryPrice: signalCandle.c,
              candleTime: new Date(signalCandle.t).toISOString(),
              checks: a.verdict.checks,
            },
            forexPlan: a.forexPlan,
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
            backtest: a.backtest,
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
        return {
          ok: false,
          error: e instanceof Error ? e.message : "Data load nahi hua. Dobara try karo.",
          data: null,
        };
      }
    },
  }),

  scanPair: defineAction({
    description:
      "Scans ONE live pair for the all-pairs scan: fetches fresh live candles (Yahoo Finance forex / Coinbase crypto, no OTC), runs the identical multi-strategy scanner (including the rejection/FVG-OB/guard/MSS-confirmation checks) on closed candles plus multi-timeframe trend and the real backtest, records the result in the live signal log, and returns a compact summary (direction, strategy count, strength, backtest Win %, trade-candle entry time, stale flag) so the client can scan all 21 pairs in parallel with real progress and rank them.",
    request: z.object({
      symbol: z.enum(SYMBOLS),
      interval: z.enum(["1m", "5m"]).default("1m"),
      key: z.string().max(64).default(""),
      deviceId: z.string().max(128).default(""),
    }),
    response: z.object({
      ok: z.boolean(),
      error: z.string().nullable(),
      data: z
        .object({
          symbol: z.string(),
          interval: z.string(),
          source: z.string(),
          stale: z.boolean(),
          direction: z.enum(["BUY", "SELL"]),
          strength: z.enum(["kamzor", "medium", "mazboot"]),
          strategyCount: z.number(),
          strategies: z.array(z.string()),
          htfAgree: z.number(),
          htfTotal: z.number(),
          entryPrice: z.number(),
          forexPlan: z.object({
            entry: z.number(),
            stopLoss: z.number(),
            takeProfit: z.number(),
            atr: z.number(),
            rr: z.number(),
            slPips: z.number(),
            tpPips: z.number(),
            slBasis: z.string(),
            tpBasis: z.string(),
          }),
          livePrice: z.number(),
          priceDecimals: z.number(),
          candleTime: z.string(),
          entryAt: z.string(),
          nextCandleAt: z.string(),
          backtest: z.object({
            total: z.number(),
            wins: z.number(),
            losses: z.number(),
            winPct: z.number().nullable(),
          }),
        })
        .nullable(),
    }),
    async handler(args) {
      // Wahi key gate jo getSignal ka hai — admin key, ya member key +
      // bandha hua device.
      if (!adminKeyOk(args.key) && !(await memberKeyOk(args.key, args.deviceId, false))) {
        return { ok: false, error: "Key accept nahi hui — apni personal key se login karke dobara try karo.", data: null };
      }
      const intervalSec = args.interval === "1m" ? 60 : 300;
      try {
        const pair = await fetchPairAnalysis(args.symbol, args.interval);
        const { a, signalCandle, forming } = pair;
        await recordSignal(args.symbol, args.interval, intervalSec, pair.candles, a, pair.nowMs);
        return {
          ok: true,
          error: null,
          data: {
            symbol: args.symbol,
            interval: args.interval,
            source: pair.source,
            stale: pair.stale,
            direction: a.verdict.direction,
            strength: a.verdict.strength,
            strategyCount: a.verdict.strategyCount,
            strategies: a.verdict.strategies,
            htfAgree: a.verdict.htfAgree,
            htfTotal: a.verdict.htfTotal,
            entryPrice: signalCandle.c,
            forexPlan: a.forexPlan,
            livePrice: forming?.c ?? signalCandle.c,
            priceDecimals: priceDecimals(args.symbol),
            candleTime: new Date(signalCandle.t).toISOString(),
            entryAt: new Date(signalCandle.t + intervalSec * 1000).toISOString(),
            nextCandleAt: new Date(signalCandle.t + intervalSec * 2 * 1000).toISOString(),
            backtest: a.backtest,
          },
        };
      } catch (e) {
        return {
          ok: false,
          error: e instanceof Error ? e.message : "Data load nahi hua. Dobara try karo.",
          data: null,
        };
      }
    },
  }),
};
