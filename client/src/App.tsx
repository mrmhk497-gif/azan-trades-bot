import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, type ApiResponse } from "./api";

// Netlify port: the Hatch SDK's actionFields() macro only spread a `name`
// prop onto these two inputs — same thing, written out by hand.
const FIELDS = {
  adminCreateKey: { label: { name: "label" } },
  verifyKey: { key: { name: "key" } },
} as const;

// Referral-key flow (sirf lock screen par): Azan ke Quotex referral links —
// dono mein se aik har lock-screen load par random dikhaya jata hai (50/50).
// Button par sirf label dikhta hai, raw URL / lid kabhi nahi.
const REFERRAL_LINKS = [
  "https://broker-qx.pro/sign-up/?lid=1571356",
  "https://broker-qx.pro/sign-up/?lid=1571324",
] as const;

// Azan ka WhatsApp number — UID yahin bheji jati hai (international
// format, + ke baghair).
const WHATSAPP_NUMBER = "923058490253";

// Netlify port: replaces the SDK's SafeAreaTopScrim — a plain spacer using
// the device safe-area inset, same background as the app.
function SafeAreaTopScrim({ backgroundColor }: { backgroundColor: string }) {
  return <div aria-hidden="true" style={{ height: "env(safe-area-inset-top, 0px)", backgroundColor }} />;
}


// ---------------------------------------------------------------------------
// V2 server contract — defensive client types + normalizer.
//
// Server upgrade (NO TRADE / TAYYAR RAHO pre-alert / forex 15m-1H ticket /
// news calendar) is being built in parallel, so the client does NOT derive
// signal types from server/src/actions.ts anymore. Har response yahan se
// guzar kar ek hi saaf shape banta hai: har naya field optional hai, aam
// alternate naam bhi qabool hain, aur jo cheez server ne nahi di wo UI mein
// banai nahi jati (nakli direction / nakli TP2 bilkul nahi). Admin/keys ke
// types ab bhi api.ts se aate hain — wo hissa chhua hi nahi gaya.
// ---------------------------------------------------------------------------

type MemberKey = ApiResponse<typeof api, "adminListKeys">["keys"][number];
type Raw = Record<string, unknown>;
type Dir = "BUY" | "SELL";
type SignalStatus = "confirmed" | "pre_alert" | "no_trade" | "news_blackout" | "cancelled";
type PanelMode = "binary" | "forex" | "news" | "otc";
type SignalMode = "binary" | "forex";

const asObj = (v: unknown): Raw =>
  v != null && typeof v === "object" && !Array.isArray(v) ? (v as Raw) : {};
const hasKeys = (o: Raw) => Object.keys(o).length > 0;

function pick(o: Raw, ...keys: string[]): unknown {
  for (const k of keys) if (o[k] != null && o[k] !== "") return o[k];
  return null;
}
function pStr(o: Raw, ...keys: string[]): string | null {
  const v = pick(o, ...keys);
  if (typeof v === "string" && v.trim()) return v.trim();
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  if (Array.isArray(v)) {
    const parts = v.filter((x): x is string => typeof x === "string" && x.trim().length > 0);
    return parts.length ? parts.join(" · ") : null;
  }
  return null;
}
function pNum(o: Raw, ...keys: string[]): number | null {
  const v = pick(o, ...keys);
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string") {
    const n = Number(v.replace(/[,\s%]/g, ""));
    return Number.isFinite(n) && v.trim() !== "" ? n : null;
  }
  return null;
}
function pBool(o: Raw, ...keys: string[]): boolean | null {
  const v = pick(o, ...keys);
  return typeof v === "boolean" ? v : null;
}
function pArr(o: Raw, ...keys: string[]): unknown[] {
  const v = pick(o, ...keys);
  return Array.isArray(v) ? v : [];
}
function isoOf(v: unknown): string | null {
  if (typeof v === "number" && Number.isFinite(v) && v > 0) {
    // seconds epoch vs ms epoch — dono qabool
    return new Date(v < 10_000_000_000 ? v * 1000 : v).toISOString();
  }
  if (typeof v === "string" && v.trim()) {
    const t = Date.parse(v);
    return Number.isFinite(t) ? new Date(t).toISOString() : null;
  }
  return null;
}
const pIso = (o: Raw, ...keys: string[]) => isoOf(pick(o, ...keys));
const msOf = (iso: string | null | undefined) => (iso ? Date.parse(iso) : NaN);

function parseDir(v: unknown): Dir | null {
  if (typeof v !== "string") return null;
  const s = v.trim().toUpperCase();
  if (["BUY", "CALL", "UP", "LONG", "UPAR", "BULLISH"].includes(s)) return "BUY";
  if (["SELL", "PUT", "DOWN", "SHORT", "NEECHE", "BEARISH"].includes(s)) return "SELL";
  return null;
}

// Interval display normalize: server "1h"/"60m" bheje ya "1H" — screen par 1H.
function normInterval(v: unknown, fallback = "1m"): string {
  const s = typeof v === "string" ? v.trim() : "";
  if (/^(1h|60m|60|1H|H1)$/.test(s)) return "1H";
  if (/^(4h|240m|4H|H4)$/.test(s)) return "4H";
  if (["1m", "5m", "10m", "15m", "30m"].includes(s)) return s;
  return s || fallback;
}
const INTERVAL_SEC: Record<string, number> = {
  "1m": 60, "5m": 300, "10m": 600, "15m": 900, "30m": 1800, "1H": 3600, "4H": 14400,
};
function intervalSecOf(iv: string): number {
  return INTERVAL_SEC[iv] ?? 60;
}

// Darja server se aata hai, client khud nahi banata. Client ke paas na model
// hai na darjon ka naap, to yahan andaza lagana screen ko jhoot bolna hoga.
type Tier = "mazboot" | "theek" | "kamzor";
type TierStats = { winPct: number; n: number; scope: string | null };
function normTier(o: Raw): { tier: Tier | null; tierStats: TierStats | null } {
  const t = pStr(o, "tier");
  const tier = t === "mazboot" || t === "theek" || t === "kamzor" ? t : null;
  const st = asObj(pick(o, "tierStats"));
  const winPct = pNum(st, "winPct");
  const n = pNum(st, "n");
  return {
    tier,
    tierStats: tier && winPct != null && n != null ? { winPct, n, scope: pStr(st, "scope") } : null,
  };
}

// Conventional pip size — sirf tab jab server ne pips na diye hon.
// (Server ke diye hue pips hamesha pehle: us ki apni definition chalegi.)
function clientPipSize(symbol: string): number {
  if (symbol === "BTC-USD") return 1;
  if (symbol === "ETH-USD") return 0.1;
  if (symbol === "SOL-USD") return 0.01;
  if (symbol === "XAU/USD") return 0.1;
  if (symbol === "XAG/USD") return 0.01;
  if (symbol === "DXY") return 0.01;
  return symbol.includes("JPY") ? 0.01 : 0.0001;
}
const round1 = (n: number) => Math.round(n * 10) / 10;
const round2 = (n: number) => Math.round(n * 100) / 100;

type ForexPlan = {
  direction: Dir | null;
  entry: number;
  stopLoss: number;
  tp1: number | null;
  tp2: number | null;
  slPips: number | null;
  tp1Pips: number | null;
  tp2Pips: number | null;
  rr1: number | null;
  rr2: number | null;
  atr: number | null;
  slBasis: string | null;
  tpBasis: string | null;
  invalidation: string | null;
  invalidationPrice: number | null;
  reason: string | null;
  timeframe: string | null;
};

function normForexPlan(rawPlan: unknown, symbol: string, dirHint: Dir | null): ForexPlan | null {
  const p = asObj(rawPlan);
  if (!hasKeys(p)) return null;
  const entry = pNum(p, "entry", "entryPrice", "price");
  const stopLoss = pNum(p, "stopLoss", "sl", "stop", "stoploss");
  if (entry == null || stopLoss == null) return null;
  const direction = parseDir(pick(p, "direction", "side")) ?? dirHint;
  const targets = pArr(p, "takeProfits", "targets", "tps").map((t) =>
    typeof t === "number" ? t : pNum(asObj(t), "price", "level", "tp", "target"),
  );
  const tp1 =
    pNum(p, "tp1", "TP1", "takeProfit1", "takeProfit", "tp", "target1") ?? targets[0] ?? null;
  let tp2 = pNum(p, "tp2", "TP2", "takeProfit2", "target2") ?? targets[1] ?? null;
  if (tp2 != null && tp1 != null && Math.abs(tp2 - tp1) < 1e-12) tp2 = null;
  const pip = clientPipSize(symbol);
  const dist = (x: number | null) => (x == null ? null : Math.abs(x - entry));
  const slDist = Math.abs(entry - stopLoss);
  const pipsFor = (x: number | null, given: number | null) =>
    given ?? (x == null ? null : round1(Math.abs(x - entry) / pip));
  const rrFor = (x: number | null, given: number | null) =>
    given ?? (x == null || slDist === 0 ? null : round2((dist(x) ?? 0) / slDist));
  const invRaw = pick(p, "invalidation", "invalidIf", "invalid", "invalidationText");
  const invObj = asObj(invRaw);
  const invalidationPrice =
    pNum(p, "invalidationPrice", "invalidationLevel") ??
    (typeof invRaw === "number" ? invRaw : pNum(invObj, "price", "level"));
  const invalidation =
    (typeof invRaw === "string" ? invRaw : pStr(invObj, "text", "label", "reason")) ??
    pStr(p, "invalidNote");
  return {
    direction,
    entry,
    stopLoss,
    tp1,
    tp2,
    slPips: pipsFor(stopLoss, pNum(p, "slPips", "stopLossPips", "riskPips")),
    tp1Pips: pipsFor(tp1, pNum(p, "tp1Pips", "TP1Pips", "takeProfit1Pips", "tpPips")),
    tp2Pips: pipsFor(tp2, pNum(p, "tp2Pips", "TP2Pips", "takeProfit2Pips")),
    rr1: rrFor(tp1, pNum(p, "rr1", "rrTp1", "tp1Rr", "riskReward1", "rr", "riskReward")),
    rr2: rrFor(tp2, pNum(p, "rr2", "rrTp2", "tp2Rr", "riskReward2")),
    atr: pNum(p, "atr", "atr14"),
    slBasis: pStr(p, "slBasis", "stopLossBasis"),
    tpBasis: pStr(p, "tpBasis", "takeProfitBasis"),
    invalidation,
    invalidationPrice,
    reason: pStr(p, "reason", "reasonLine", "wajah", "why", "summary", "note"),
    timeframe: pStr(p, "timeframe", "interval") ? normInterval(pStr(p, "timeframe", "interval")) : null,
  };
}

type PreAlert = {
  direction: Dir | null;
  confirmAt: string | null;
  entryAt: string | null;
  prepSeconds: number | null;
  confirmIf: string | null;
  cancelIf: string | null;
  reason: string | null;
  strategies: string[];
};

function normPreAlert(raw: unknown): PreAlert | null {
  const a = asObj(raw);
  if (!hasKeys(a)) return null;
  return {
    direction: parseDir(
      pick(a, "likelyDirection", "direction", "mumkinDirection", "expectedDirection", "side"),
    ),
    confirmAt: pIso(a, "confirmAt", "confirmationAt", "confirmTime", "candleCloseAt", "closesAt", "closeAt"),
    entryAt: pIso(a, "entryAt", "entryTime", "nextCandleAt"),
    prepSeconds: pNum(a, "prepSeconds", "preparationSeconds", "prepSec"),
    confirmIf: pStr(a, "confirmIf", "confirmsIf", "whatConfirms", "confirmCondition", "confirmation", "confirmNote"),
    cancelIf: pStr(a, "cancelIf", "cancelsIf", "whatCancels", "cancelCondition", "invalidation", "cancelNote"),
    reason: pStr(a, "reason", "note", "message", "wajah", "setup"),
    strategies: pArr(a, "strategies", "strategyNames").filter((x): x is string => typeof x === "string"),
  };
}

type NewsInfo = {
  event: string | null;
  time: string | null;
  safeAt: string | null;
  currency: string | null;
  impact: string | null;
};

function normNewsInfo(top: Raw, sig: Raw): NewsInfo | null {
  const candidates = [
    pick(top, "newsBlackout", "blackout", "news", "newsEvent"),
    pick(sig, "newsBlackout", "blackout", "news", "newsEvent"),
  ];
  for (const c of candidates) {
    if (c === true) {
      return {
        event: pStr(top, "newsEventName", "eventName", "event") ?? pStr(sig, "eventName", "event"),
        time: pIso(top, "newsTime", "eventTime") ?? pIso(sig, "newsTime", "eventTime"),
        safeAt: pIso(top, "safeAt", "blackoutUntil", "resumeAt") ?? pIso(sig, "safeAt", "blackoutUntil"),
        currency: pStr(top, "newsCurrency", "currency"),
        impact: pStr(top, "newsImpact", "impact"),
      };
    }
    const o = asObj(c);
    if (hasKeys(o)) {
      // {active:false} wala object blackout nahi hai
      if (pBool(o, "active", "isBlackout", "blocked") === false) continue;
      return {
        event: pStr(o, "event", "title", "name", "eventName", "headline"),
        time: pIso(o, "time", "at", "eventTime", "releaseAt", "startsAt"),
        safeAt: pIso(o, "safeAt", "blackoutUntil", "until", "endsAt", "endAt", "resumeAt", "safeTime"),
        currency: pStr(o, "currency", "ccy"),
        impact: pStr(o, "impact", "importance"),
      };
    }
  }
  return null;
}

function statusFromWord(w: string | null): SignalStatus | null {
  if (!w) return null;
  const s = w.toUpperCase().replace(/[\s-]+/g, "_");
  if (s.includes("BLACKOUT") || s.includes("NEWS")) return "news_blackout";
  if (s.includes("CANCEL")) return "cancelled";
  if (s.includes("PRE") || s.includes("TAYYAR") || s.includes("ALERT") || s.includes("PENDING") || s.includes("FORMING"))
    return "pre_alert";
  if (s.includes("NO_TRADE") || s.includes("NOTRADE") || s === "NONE" || s === "WAIT" || s.includes("SKIP") || s.includes("NO_SIGNAL"))
    return "no_trade";
  if (s.includes("CONFIRM") || s === "SIGNAL" || s === "TRADE" || s === "BUY" || s === "SELL" || s === "LIVE" || s === "READY")
    return "confirmed";
  return null;
}

function resolveStatus(args: {
  explicit: SignalStatus | null;
  direction: Dir | null;
  preAlert: PreAlert | null;
  news: NewsInfo | null;
  reason: string | null;
}): SignalStatus {
  const { explicit, direction, preAlert, news, reason } = args;
  if (explicit === "news_blackout" || explicit === "cancelled") return explicit;
  if (explicit === "no_trade") {
    // NO TRADE ki wajah news hai to card bhi NEWS wala hona chahiye
    if (news || (reason && /\bnews\b|khabar|blackout/i.test(reason))) return "news_blackout";
    return "no_trade";
  }
  if (explicit === "pre_alert") return news && !preAlert ? "news_blackout" : "pre_alert";
  if (explicit === "confirmed" && direction) return "confirmed";
  if (news && !direction) return "news_blackout";
  // Explicit status nahi aaya lekin future confirmAt wala pre-alert hai:
  // pre-alert hi asal card hai (current candle wala signal wese bhi late hota).
  if (preAlert && (msOf(preAlert.confirmAt) > Date.now() - 5000 || !direction)) return "pre_alert";
  if (direction) return "confirmed";
  // Direction hi nahi mila — imaandar default NO TRADE hai, andaza kabhi nahi.
  return "no_trade";
}

type Candle = { t: number; o: number; h: number; l: number; c: number };
type Backtest = { total: number; wins: number; losses: number; winPct: number | null; note: string | null };

function normBacktest(raw: unknown): Backtest {
  const b = asObj(raw);
  return {
    total: pNum(b, "total", "trades", "signals", "count") ?? 0,
    wins: pNum(b, "wins", "win") ?? 0,
    losses: pNum(b, "losses", "loss") ?? 0,
    winPct: pNum(b, "winPct", "winRate", "winPercent"),
    note: pStr(b, "note", "description", "label", "basis"),
  };
}

type SignalData = {
  symbol: string;
  kind: "crypto" | "forex";
  source: string;
  priceDecimals: number;
  stale: boolean;
  interval: string;
  intervalSec: number;
  mode: SignalMode | null;
  livePrice: number;
  changePct: number;
  entryAt: string | null;
  nextCandleAt: string | null;
  confirmAt: string | null;
  prepSeconds: number | null;
  status: SignalStatus;
  chartInterval: string;
  warnings: string[];
  stillTradeable: boolean | null;
  lateBySeconds: number | null;
  confirmPending: boolean;
  confirmRetryAfterMs: number | null;
  tier: Tier | null;
  tierStats: TierStats | null;
  setupKind: string | null;
  rank: number | null;
  infoOnly: boolean;
  mtg: { winPct: number; n: number } | null;
  reasonCode: string | null;
  headline: string | null;
  scannerNote: string | null;
  scannerChecks: { label: string; state: string }[];
  reason: string | null;
  retryAt: string | null;
  retryHint: string | null;
  preAlert: PreAlert | null;
  news: NewsInfo | null;
  signal: {
    direction: Dir | null;
    strength: string;
    strategies: string[];
    strategyCount: number;
    htfAgree: number;
    htfTotal: number;
    entryPrice: number | null;
    candleTime: string | null;
    checks: { label: string; state: string }[];
    confidence: number | null;
    confidenceLabel: string | null;
    score: number | null;
    decisionSource: string | null;
  };
  forexPlan: ForexPlan | null;
  trend: string;
  rsi: number | null;
  poc: number | null;
  support: number | null;
  resistance: number | null;
  supports: number[];
  resistances: number[];
  zones: { demand: { top: number; bottom: number }[]; supply: { top: number; bottom: number }[] };
  priceZone: string;
  hasForming: boolean;
  backtest: Backtest;
  candles: Candle[];
  emaFast: (number | null)[];
  emaSlow: (number | null)[];
  log: { id: number; candleTime: string; direction: Dir; entryPrice: number; confidence: number; outcome: string }[];
  logStats: { total: number; wins: number; losses: number; pending: number; winPct: number | null; winPct7d: number | null; n7d: number; winPct30d: number | null; n30d: number; losingStreak: number };
};

const numList = (v: unknown[]) => v.filter((x): x is number => typeof x === "number" && Number.isFinite(x));
const zoneList = (v: unknown[]) =>
  v
    .map((z) => {
      const o = asObj(z);
      const top = pNum(o, "top", "high");
      const bottom = pNum(o, "bottom", "low");
      return top != null && bottom != null ? { top, bottom } : null;
    })
    .filter((z): z is { top: number; bottom: number } => z != null);

function normConfidence(o: Raw): { pct: number | null; label: string | null } {
  let pct = pNum(o, "confidencePct", "confidencePercent", "confidence");
  if (pct != null && pct > 0 && pct <= 1) pct = Math.round(pct * 100);
  if (pct != null && (pct < 0 || pct > 100)) pct = null;
  return { pct, label: pStr(o, "confidenceLabel", "strengthLabel", "strength") };
}

// Real server shape (binary + forex + scanner ek hi response mein) ko upar
// wale canonical shape mein badalta hai. Scanner checklist sirf dekhne ke
// liye hai — signal exhaustion score se banta hai, is liye confidence bhi
// score aur us ke checks dikhata hai, strategies ki tadaad nahi.
function translateRealSignal(raw: Raw, wantMode: SignalMode): Raw {
  const bin = asObj(pick(raw, "binary"));
  const fx = asObj(pick(raw, "forex"));
  if (!hasKeys(bin) && !hasKeys(fx)) return raw;
  const scanner = asObj(pick(raw, "scanner"));
  const checksOf = (o: Raw) =>
    pArr(o, "checks").map((c) => {
      const x = asObj(c);
      const side = pStr(x, "side");
      const pts = pNum(x, "points");
      return {
        label: `${pStr(x, "label") ?? ""}${pts ? ` · ${pts} point` : ""}`,
        state: side === "BUY" ? "buy" : side === "SELL" ? "sell" : "neutral",
      };
    });
  const base: Raw = {
    ...raw,
    chartInterval: normInterval(pick(raw, "interval")),
    scannerNote: pStr(scanner, "note"),
    scannerChecks: pArr(scanner, "checks").map((c) => {
      const x = asObj(c);
      return { label: pStr(x, "label") ?? "", state: pStr(x, "state") ?? "neutral" };
    }),
  };
  delete base.binary;
  delete base.forex;
  delete base.scanner;

  if (wantMode === "forex" && hasKeys(fx)) {
    const plan = asObj(pick(fx, "plan"));
    const iv = normInterval(pick(fx, "interval"), "15m");
    return {
      ...base,
      interval: iv,
      intervalSec: intervalSecOf(iv),
      status: pStr(fx, "state") === "SIGNAL" ? "CONFIRMED" : "NO_TRADE",
      reasonCode: pStr(fx, "reasonCode"),
      reason: pStr(fx, "reason"),
      warnings: pArr(fx, "warnings"),
      newsBlackout: pStr(fx, "reasonCode") === "news_blackout" ? { event: null } : null,
      entryAt: null,
      backtest: { total: 0, wins: 0, losses: 0, winPct: null, note: pStr(fx, "backtestNote") },
      signal: {
        direction: pick(plan, "direction"),
        strength: pStr(plan, "strength") ?? "kamzor",
        strategies: [],
        strategyCount: 0,
        score: pNum(plan, "score"),
        htfAgree: 0,
        htfTotal: 0,
        entryPrice: pNum(plan, "entry"),
        candleTime: pick(fx, "candleTime"),
        checks: [],
      },
      forexPlan: hasKeys(plan)
        ? {
            ...plan,
            timeframe: iv,
            reason: pStr(plan, "entryNote"),
            invalidation: pStr(plan, "invalidationReason"),
            invalidationPrice: pNum(plan, "invalidation"),
          }
        : null,
    };
  }

  const state = pStr(bin, "state") ?? "NO_TRADE";
  const reason = pStr(bin, "reason");
  const bt = asObj(pick(raw, "backtest"));
  const eventMatch = reason?.match(/^NEWS[^.]*\.\s*([^.]+)\./);
  return {
    ...base,
    status: state === "CONFIRM_PENDING" ? "PRE_ALERT" : state,
    confirmPending: state === "CONFIRM_PENDING",
    confirmRetryAfterMs: pNum(bin, "confirmRetryAfterMs"),
    stillTradeable: pBool(bin, "stillTradeable"),
    lateBySeconds: pNum(bin, "lateBySeconds"),
    tier: pStr(bin, "tier"),
    tierStats: pick(bin, "tierStats"),
    setupKind: pStr(bin, "setupKind"),
    rank: pNum(bin, "rank"),
    infoOnly: pBool(bin, "infoOnly") ?? false,
    mtg: (() => { const m = asObj(pick(bin, "mtg")); const w = pNum(m, "winPct"); const n = pNum(m, "n"); return w != null && n != null ? { winPct: w, n } : null; })(),
    reasonCode: pStr(bin, "reasonCode"),
    headline: pStr(bin, "headline"),
    reason,
    warnings: pArr(bin, "warnings"),
    newsBlackout: pStr(bin, "reasonCode") === "news_blackout" ? { event: eventMatch?.[1]?.trim() ?? null } : null,
    entryAt: pick(bin, "entryAt"),
    confirmAt: pick(bin, "confirmAt"),
    prepSeconds: pNum(bin, "prepSeconds"),
    retryAt: state === "NO_TRADE" ? pick(bin, "confirmAt") : null,
    backtest: {
      ...bt,
      note: [pStr(bt, "scope"), pStr(bt, "breakevenNote")].filter(Boolean).join(" "),
    },
    preAlert:
      state === "PRE_ALERT" || state === "CONFIRM_PENDING"
        ? {
            likelyDirection: pick(bin, "direction"),
            confirmAt: pick(bin, "confirmAt"),
            entryAt: pick(bin, "entryAt"),
            prepSeconds: pNum(bin, "prepSeconds"),
            confirmIf: pArr(bin, "whatWouldConfirm"),
            cancelIf: pArr(bin, "whatWouldCancel"),
            reason: pStr(bin, "headline"),
          }
        : null,
    signal: {
      direction: state === "PRE_ALERT" || state === "CONFIRM_PENDING" ? null : pick(bin, "direction"),
      strength: pStr(bin, "strength") ?? "kamzor",
      strategies: pArr(bin, "checks")
        .filter((c) => (pNum(asObj(c), "points") ?? 0) > 0 || ["setup", "ml"].includes(pStr(asObj(c), "key") ?? ""))
        .map((c) => pStr(asObj(c), "label") ?? "")
        .filter(Boolean),
      strategyCount: 0,
      score: pNum(bin, "score"),
      // Model ka raw score yahan nahi aata — wo win% nahi hai.
      decisionSource: pStr(bin, "decisionSource"),
      htfAgree: pNum(bin, "htfAgree") ?? 0,
      htfTotal: pNum(bin, "htfTotal") ?? 0,
      entryPrice: pNum(bin, "entryPrice"),
      candleTime: pick(bin, "candleTime"),
      checks: checksOf(bin),
    },
    forexPlan: null,
  };
}

function normSignalData(rawIn: unknown, wantMode: SignalMode): SignalData {
  const raw = translateRealSignal(asObj(rawIn), wantMode);
  const sig = asObj(pick(raw, "signal", "verdict"));
  const symbol = pStr(raw, "symbol", "pair") ?? "";
  const interval = normInterval(pick(raw, "interval", "timeframe") ?? pick(sig, "interval", "timeframe"), "1m");
  const intervalSec = pNum(raw, "intervalSec", "intervalSeconds") ?? intervalSecOf(interval);
  const direction = parseDir(pick(sig, "direction", "side") ?? pick(raw, "direction", "side"));
  const preAlert = normPreAlert(pick(raw, "preAlert", "pre_alert", "tayyarRaho", "alert") ?? pick(sig, "preAlert", "pre_alert"));
  const news = normNewsInfo(raw, sig);
  const reason =
    pStr(sig, "reason", "noTradeReason", "reasonUrdu", "wajah", "message", "explanation") ??
    pStr(raw, "reason", "noTradeReason", "reasonUrdu", "wajah", "message", "explanation", "note");
  const explicit =
    statusFromWord(pStr(sig, "status", "state", "decision", "type", "phase")) ??
    statusFromWord(pStr(raw, "status", "state", "decision", "type", "phase")) ??
    statusFromWord(typeof pick(sig, "direction") === "string" ? (pick(sig, "direction") as string) : null);
  const status = resolveStatus({ explicit, direction, preAlert, news, reason });
  const entryAt = pIso(raw, "entryAt", "entryTime") ?? pIso(sig, "entryAt", "entryTime") ?? preAlert?.entryAt ?? null;
  const nextCandleAt =
    pIso(raw, "nextCandleAt", "expiryAt", "closeAt", "candleCloseAt") ??
    (entryAt ? new Date(Date.parse(entryAt) + intervalSec * 1000).toISOString() : null);
  const zonesRaw = asObj(pick(raw, "zones"));
  const conf = normConfidence(sig);
  const modeWord = (pStr(raw, "mode") ?? "").toLowerCase();
  return {
    symbol,
    kind: pStr(raw, "kind") === "crypto" || /^(BTC|ETH|SOL)/.test(symbol) ? "crypto" : "forex",
    source: pStr(raw, "source") ?? "live feed",
    priceDecimals: pNum(raw, "priceDecimals", "decimals") ?? (symbol.includes("JPY") || symbol.startsWith("XAU") ? 3 : 5),
    stale: pBool(raw, "stale", "marketClosed") ?? false,
    interval,
    intervalSec,
    mode: modeWord === "forex" || modeWord === "binary" ? (modeWord as SignalMode) : wantMode,
    livePrice: pNum(raw, "livePrice", "price", "lastPrice") ?? 0,
    changePct: pNum(raw, "changePct", "changePercent") ?? 0,
    entryAt,
    nextCandleAt,
    confirmAt: pIso(raw, "confirmAt", "confirmationAt", "confirmedAt") ?? pIso(sig, "confirmAt", "confirmedAt") ?? preAlert?.confirmAt ?? null,
    prepSeconds: pNum(raw, "prepSeconds", "preparationSeconds") ?? pNum(sig, "prepSeconds") ?? preAlert?.prepSeconds ?? null,
    status,
    chartInterval: pStr(raw, "chartInterval") ?? interval,
    warnings: pArr(raw, "warnings").filter((x): x is string => typeof x === "string"),
    stillTradeable: pBool(raw, "stillTradeable"),
    lateBySeconds: pNum(raw, "lateBySeconds"),
    confirmPending: pBool(raw, "confirmPending") ?? false,
    confirmRetryAfterMs: pNum(raw, "confirmRetryAfterMs"),
    ...normTier(raw),
    setupKind: pStr(raw, "setupKind"),
    rank: pNum(raw, "rank"),
    infoOnly: pBool(raw, "infoOnly") ?? false,
    mtg: (() => { const m = asObj(pick(raw, "mtg")); const w = pNum(m, "winPct"); const n = pNum(m, "n"); return w != null && n != null ? { winPct: w, n } : null; })(),
    reasonCode: pStr(raw, "reasonCode"),
    headline: pStr(raw, "headline"),
    scannerNote: pStr(raw, "scannerNote"),
    scannerChecks: pArr(raw, "scannerChecks").map((c) => { const o = asObj(c); return { label: pStr(o, "label") ?? "", state: pStr(o, "state") ?? "neutral" }; }).filter((c) => c.label),
    reason,
    retryAt: pIso(raw, "retryAt", "tryAgainAt", "nextTryAt", "retryTime") ?? pIso(sig, "retryAt", "tryAgainAt"),
    retryHint: pStr(raw, "retryHint", "tryAgainHint", "nextStep", "retryNote") ?? pStr(sig, "retryHint", "nextStep"),
    preAlert,
    news,
    signal: {
      direction: status === "confirmed" ? direction : status === "pre_alert" ? null : direction,
      strength: pStr(sig, "strength") ?? "kamzor",
      strategies: pArr(sig, "strategies", "agreedStrategies", "strategyNames").filter(
        (x): x is string => typeof x === "string",
      ),
      strategyCount: pNum(sig, "strategyCount", "strategiesCount", "agreeCount") ?? 0,
      htfAgree: pNum(sig, "htfAgree") ?? 0,
      htfTotal: pNum(sig, "htfTotal") ?? 0,
      entryPrice: pNum(sig, "entryPrice", "price"),
      candleTime: pIso(sig, "candleTime", "signalCandleAt") ?? pIso(raw, "candleTime", "asOf"),
      checks: pArr(sig, "checks").map((c) => {
        const o = asObj(c);
        return { label: pStr(o, "label", "name") ?? "", state: pStr(o, "state") ?? "neutral" };
      }).filter((c) => c.label),
      confidence: conf.pct,
      confidenceLabel: conf.label,
      score: pNum(sig, "score"),
      decisionSource: pStr(sig, "decisionSource"),
    },
    forexPlan: normForexPlan(pick(raw, "forexPlan", "forex", "plan", "tradePlan") ?? pick(sig, "forexPlan", "plan"), symbol, direction),
    trend: pStr(raw, "trend", "trendLabel") ?? "SIDEWAYS",
    rsi: pNum(raw, "rsi"),
    poc: pNum(raw, "poc"),
    support: pNum(raw, "support"),
    resistance: pNum(raw, "resistance"),
    supports: numList(pArr(raw, "supports")),
    resistances: numList(pArr(raw, "resistances")),
    zones: { demand: zoneList(pArr(zonesRaw, "demand")), supply: zoneList(pArr(zonesRaw, "supply")) },
    priceZone: pStr(raw, "priceZone") ?? "none",
    hasForming: pBool(raw, "hasForming", "forming") ?? false,
    backtest: normBacktest(pick(raw, "backtest")),
    candles: pArr(raw, "candles")
      .map((c) => {
        const o = asObj(c);
        const t = pNum(o, "t", "time");
        const [op, h, l, cl] = [pNum(o, "o", "open"), pNum(o, "h", "high"), pNum(o, "l", "low"), pNum(o, "c", "close")];
        return t != null && op != null && h != null && l != null && cl != null ? { t, o: op, h, l, c: cl } : null;
      })
      .filter((c): c is Candle => c != null),
    emaFast: pArr(raw, "emaFast").map((x) => (typeof x === "number" ? x : null)),
    emaSlow: pArr(raw, "emaSlow").map((x) => (typeof x === "number" ? x : null)),
    log: pArr(raw, "log", "signalLog")
      .map((r, i) => {
        const o = asObj(r);
        const d = parseDir(pick(o, "direction"));
        const ep = pNum(o, "entryPrice", "price");
        const ct = pIso(o, "candleTime", "time");
        return d && ep != null && ct
          ? { id: pNum(o, "id") ?? i, candleTime: ct, direction: d, entryPrice: ep, confidence: pNum(o, "confidence", "strategyCount") ?? 0, outcome: pStr(o, "outcome") ?? "pending" }
          : null;
      })
      .filter((r): r is SignalData["log"][number] => r != null),
    logStats: (() => {
      const s = asObj(pick(raw, "logStats"));
      return {
        total: pNum(s, "total") ?? 0,
        wins: pNum(s, "wins") ?? 0,
        losses: pNum(s, "losses") ?? 0,
        pending: pNum(s, "pending") ?? 0,
        winPct: pNum(s, "winPct", "winRate"),
        winPct7d: pNum(s, "winPct7d"), n7d: pNum(s, "n7d") ?? 0,
        winPct30d: pNum(s, "winPct30d"), n30d: pNum(s, "n30d") ?? 0,
        losingStreak: pNum(s, "losingStreak") ?? 0,
      };
    })(),
  };
}

type ScanRow = {
  symbol: string;
  interval: string;
  stale: boolean;
  status: SignalStatus;
  direction: Dir | null;
  reason: string | null;
  strength: string;
  strategyCount: number;
  strategies: string[];
  htfAgree: number;
  htfTotal: number;
  forexPlan: ForexPlan | null;
  livePrice: number;
  priceDecimals: number;
  entryAt: string | null;
  confirmAt: string | null;
  preAlert: PreAlert | null;
  news: NewsInfo | null;
  backtest: Backtest;
  tier: Tier | null;
  tierStats: TierStats | null;
  setupKind: string | null;
  rank: number | null;
  infoOnly: boolean;
  mtg: { winPct: number; n: number } | null;
  reasonCode: string | null;
};

function normScanRow(rawIn: unknown, wantMode: SignalMode = "binary"): ScanRow {
  const raw = translateRealSignal(asObj(rawIn), wantMode);
  const sig = hasKeys(asObj(pick(raw, "signal"))) ? asObj(pick(raw, "signal")) : raw;
  const symbol = pStr(raw, "symbol", "pair") ?? "";
  const direction = parseDir(pick(sig, "direction", "side") ?? pick(raw, "direction", "side"));
  const preAlert = normPreAlert(pick(raw, "preAlert", "pre_alert", "tayyarRaho") ?? pick(sig, "preAlert"));
  const news = normNewsInfo(raw, sig);
  const reason = pStr(sig, "reason", "noTradeReason", "wajah", "message") ?? pStr(raw, "reason", "noTradeReason", "wajah", "message");
  const explicit =
    statusFromWord(pStr(sig, "status", "state", "decision", "phase")) ??
    statusFromWord(pStr(raw, "status", "state", "decision", "phase")) ??
    statusFromWord(typeof pick(sig, "direction") === "string" ? (pick(sig, "direction") as string) : null);
  return {
    symbol,
    interval: normInterval(pick(raw, "interval", "timeframe")),
    stale: pBool(raw, "stale", "marketClosed") ?? false,
    status: resolveStatus({ explicit, direction, preAlert, news, reason }),
    // Scan ki har row chalti candle ki hai, to direction pre-alert mein hoti
    // hai. Ranking ke liye wo yahin chahiye.
    direction: direction ?? preAlert?.direction ?? null,
    reason,
    strength: pStr(sig, "strength") ?? "kamzor",
    strategyCount: pNum(sig, "strategyCount", "agreeCount") || (pNum(sig, "score") ?? 0),
    strategies: pArr(sig, "strategies").filter((x): x is string => typeof x === "string"),
    htfAgree: pNum(sig, "htfAgree") ?? 0,
    htfTotal: pNum(sig, "htfTotal") ?? 0,
    forexPlan: normForexPlan(pick(raw, "forexPlan", "forex", "plan", "tradePlan"), symbol, direction),
    livePrice: pNum(raw, "livePrice", "price") ?? 0,
    priceDecimals: pNum(raw, "priceDecimals", "decimals") ?? 5,
    entryAt: pIso(raw, "entryAt", "entryTime") ?? preAlert?.entryAt ?? null,
    confirmAt: pIso(raw, "confirmAt", "confirmedAt") ?? preAlert?.confirmAt ?? null,
    preAlert,
    news,
    backtest: normBacktest(pick(raw, "backtest")),
    ...normTier(raw),
    setupKind: pStr(raw, "setupKind"),
    rank: pNum(raw, "rank"),
    infoOnly: pBool(raw, "infoOnly") ?? false,
    mtg: null,
    reasonCode: pStr(raw, "reasonCode"),
  };
}

// ---------------------------------------------------------------------------
// Raw action calls. api.ts purane interval type ("1m"|"5m") par band hai aur
// is task mein wo file meri nahi hai, is liye signal/news calls yahin se jati
// hain — wahi endpoint, wahi {action,args} shape jo api.ts use karta hai.
// "1H" ki spelling server par depend karti hai: validation 400 aaye to
// "1h"/"60m" bhi try hote hain (sirf failure par, koi loop nahi).
// ---------------------------------------------------------------------------

async function callRaw(action: string, args: Raw): Promise<{ status: number; body: Raw }> {
  const res = await fetch("/.netlify/functions/actions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action, args }),
  });
  let body: Raw = {};
  try {
    body = asObj(await res.json());
  } catch {
    /* body khaali rahega — status hi kaafi hai */
  }
  return { status: res.status, body };
}

type SignalArgs = {
  symbol: string;
  interval: string;
  mode: SignalMode;
  key: string;
  deviceId: string;
  confirm?: boolean;
  confirmCandleAt?: string | null;
};

async function callSignalAction(
  action: "getSignal" | "scanPair",
  args: SignalArgs,
): Promise<{ ok: boolean; error: string | null; data: unknown }> {
  // Binary 1m-30m hai, forex 1m-4H. Forex par bhi chart ke liye ek binary
  // interval jata hai: chuna hua timeframe binary list mein ho to wohi,
  // warna 30m, taake 1H/4H ka plan 5m ke chart par be-maani na lagay.
  const serverTf = args.interval === "1H" ? "1h" : args.interval === "4H" ? "4h" : args.interval;
  const chartIv = ["1m", "5m", "10m", "15m", "30m"].includes(args.interval) ? args.interval : "30m";
  const serverArgs: Raw =
    action === "scanPair"
      ? { symbol: args.symbol, interval: chartIv, key: args.key, deviceId: args.deviceId }
      : {
          symbol: args.symbol,
          interval: args.mode === "forex" ? chartIv : args.interval,
          forexInterval: args.mode === "forex" ? serverTf : "15m",
          phase: args.confirm ? "confirm" : "generate",
          ...(args.confirm && args.confirmCandleAt ? { confirmCandleAt: args.confirmCandleAt } : {}),
          key: args.key,
          deviceId: args.deviceId,
        };
  const last = await callRaw(action, serverArgs);
  if (last.status === 400) {
    return {
      ok: false,
      error:
        args.mode === "forex"
          ? "Server ne forex timeframe qabool nahi kiya (400). Nakli signal nahi dikhaya jayega."
          : "Server ne request qabool nahi ki (400) — dobara try karo.",
      data: null,
    };
  }
  if (last.status >= 500) throw new Error(`Server se jawab nahi mila (HTTP ${last.status}). Dobara try karo.`);
  return {
    ok: last.body.ok === true,
    error: pStr(last.body, "error", "message"),
    data: pick(last.body, "data") ?? (last.body.ok === true ? last.body : null),
  };
}

// Live market pairs only — koi OTC pair nahi hai. Forex live Yahoo Finance
// se, crypto live Coinbase se (server har response mein source likhta hai).
// Pair dropdown ka order user ki TradingView watchlist wala hai (EUR/GBP
// pehle … DXY tak); jo pairs watchlist mein nahi lekin bot mein pehle se
// thay, wo end par hain. Kul 21 live pairs — koi OTC nahi.
const ALL_PAIRS = [
  "EUR/GBP",
  "EUR/USD",
  "AUD/JPY",
  "CAD/JPY",
  "EUR/JPY",
  "GBP/USD",
  "GBP/JPY",
  "AUD/USD",
  "USD/JPY",
  "USD/CAD",
  "XAU/USD",
  "GBP/AUD",
  "BTC-USD",
  "XAG/USD",
  "DXY",
  "NZD/USD",
  "USD/CHF",
  "EUR/CHF",
  "CHF/JPY",
  "ETH-USD",
  "SOL-USD",
] as const;
type SymbolId = (typeof ALL_PAIRS)[number];
// Interval ab mode par hai: binary 1m/5m, forex 15m/1H.

function pairLabel(id: string): string {
  if (id === "XAU/USD") return "XAU/USD (Gold)";
  if (id === "XAG/USD") return "XAG/USD (Silver)";
  if (id === "DXY") return "DXY (US Dollar Index)";
  return id.replace("-USD", "/USD");
}

function fmtPrice(n: number, decimals: number): string {
  return n.toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}

function fmtTime(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
}

function fmtClock(iso: string): string {
  return new Date(iso).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

type ZoneBand = { top: number; bottom: number };

// Binary expiry label: timeframe hi expiry hai (1m = 1 MINUTE, 5m = 5 MINUTES).
function expiryLabel(interval: string): string {
  const m: Record<string, string> = {
    "1m": "1 MINUTE", "5m": "5 MINUTES", "10m": "10 MINUTES",
    "15m": "15 MINUTES", "30m": "30 MINUTES", "1H": "1 HOUR", "4H": "4 HOURS",
  };
  return m[interval] ?? interval;
}

// TradingView embedded chart — Azan ki hidayat 22 Dec 2026: pair open
// karein to neeche chart bhi open ho, taake idea ho kis candle par trade
// leni hai. Pair/timeframe badalne par chart badal jata hai (key se iframe
// dobara banta hai). Sirf chart hai, koi bojh nahi.
const TV_SYMBOLS: Record<string, string> = {
  "XAU/USD": "OANDA:XAUUSD", "XAG/USD": "OANDA:XAGUSD", "DXY": "TVC:DXY",
  "BTC-USD": "COINBASE:BTCUSD", "ETH-USD": "COINBASE:ETHUSD", "SOL-USD": "COINBASE:SOLUSD",
};
function tvSymbol(id: string): string {
  return TV_SYMBOLS[id] ?? `FX:${id.replace("/", "")}`;
}
function tvInterval(interval: string): string {
  const m: Record<string, string> = { "1m": "1", "5m": "5", "10m": "10", "15m": "15", "30m": "30", "1H": "60", "4H": "240" };
  return m[interval] ?? "5";
}
function TradingViewChart({ symbol, interval, hasOwnChart = false }: { symbol: string; interval: string; hasOwnChart?: boolean }) {
  const sym = tvSymbol(symbol);
  const src = `https://s.tradingview.com/widgetembed/?symbol=${encodeURIComponent(sym)}&interval=${tvInterval(interval)}&theme=dark&style=1&timezone=Asia%2FKarachi&locale=en&hide_top_toolbar=1&hide_legend=1&save_image=0&withdateranges=0`;
  // Login ki zaroorat nahi — ye public embedded widget hai. Agar phir bhi
  // load na ho (web page not available), khaali error kabhi nahi: bot ka
  // apna candle chart neeche fallback hai.
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setLoaded(false); setFailed(false);
    const id = window.setTimeout(() => setFailed((f) => f || true), 9000);
    return () => window.clearTimeout(id);
  }, [sym, interval]);
  useEffect(() => { if (loaded) setFailed(false); }, [loaded]);
  return (
    <section aria-label="TradingView chart" className="gold-card mt-3 overflow-hidden rounded-[var(--radius)] bg-[var(--surface)]">
      <h2 className="font-display px-3 pt-3 text-base font-bold">
        TradingView Chart{" "}
        <span className="font-mono text-xs font-medium text-[var(--dim)]">{pairLabel(symbol)} · {interval}</span>
      </h2>
      {failed && !loaded ? (
        <p className="px-3 py-4 text-center text-sm text-[var(--dim)]">
          TradingView chart load nahi hua. {hasOwnChart ? "Bot ka apna candle chart neeche hai — wahi candles hain jin par signal bana hai." : "GENERATE dabao, bot ka apna candle chart signal ke saath aa jayega."}
        </p>
      ) : (
        <iframe
          key={`${sym}-${interval}`}
          title={`TradingView ${pairLabel(symbol)} ${interval}`}
          src={src}
          className="block h-[380px] w-full border-0"
          loading="lazy"
          allowFullScreen
          onLoad={() => setLoaded(true)}
        />
      )}
    </section>
  );
}

/** Entry candle ka waqt bara aur saaf — chart dekh kar foran samajh aye
 * konsi candle hai. Expiry band honay ka waqt bhi saath. */
function EntryCandleLine({ entryMs, intervalSec, now }: { entryMs: number; intervalSec: number; now: number }) {
  if (!Number.isFinite(entryMs)) return null;
  const closeMs = entryMs + intervalSec * 1000;
  const fmt = (ms: number) => new Date(ms).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  return (
    <p className="mt-3 rounded-xl bg-[var(--surface-2)] px-3 py-3 text-center text-lg font-bold leading-snug">
      Trade is candle par: <span className="tnum font-mono" style={{ color: "var(--gold-bright)" }}>{fmt(entryMs)}</span> wali candle khulte hi
      <span className="mt-0.5 block text-sm font-semibold text-[var(--dim)]">
        Expiry: candle <span className="tnum font-mono">{fmt(closeMs)}</span> par band hogi
        {entryMs > now ? <> · khulne mein <span className="tnum font-mono">{fmtCountdown(entryMs - now)}</span></> : null}
      </span>
    </p>
  );
}

// Timeframe ki list, teeno panels ke liye ek hi. 360px par saat buttons bhi
// poori aati hain kyunke label chhota hai (1m, 5m, …) — lambay "15 MINUTES"
// walay buttons is list ko phone se bahar dhakel detay.

/** MTG chance — sirf jahan backtest mein asal mein naapa gaya (5m crypto
 * MAZBOOT/THEEK). Risk chhupana nahi: rakam dugni, risk dugna. */
function MtgLine({ mtg }: { mtg: { winPct: number; n: number } | null }) {
  if (!mtg)
    return <p className="mt-2 text-center text-sm text-[var(--dim)]">MTG nahi — is setup par test mein MTG ka chance kamzor tha.</p>;
  return (
    <p className="mt-2 rounded-xl bg-[var(--surface-2)] px-3 py-2.5 text-center text-base font-bold">
      MTG chance: <span className="tnum font-mono" style={{ color: "var(--gold-bright)" }}>{mtg.winPct.toFixed(1)}%</span>
      <span className="block text-xs font-semibold text-[var(--dim)]">
        Pehli trade haar jaye to agli candle par wahi direction test mein itni dafa jeeti ({mtg.n.toLocaleString("en-US")} haar par naapa). MTG mein rakam dugni hoti hai, risk bhi dugna — dono haar jayein to nuqsan pehli rakam ka 3 guna.
      </span>
    </p>
  );
}

function TimeframePicker({
  options, value, onChange, label,
}: {
  options: readonly string[]; value: string; onChange: (iv: string) => void; label: string;
}) {
  return (
    <div
      className="mt-2 grid gap-1"
      style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}
      role="group"
      aria-label={label}
    >
      {options.map((iv) => (
        <button
          key={iv}
          onClick={() => onChange(iv)}
          aria-pressed={value === iv}
          className="font-display min-w-0 rounded-xl border-2 px-0.5 py-2.5 text-sm font-bold"
          style={{
            borderColor: value === iv ? "var(--gold)" : "var(--border)",
            background: value === iv ? "var(--surface-2)" : "transparent",
            color: value === iv ? "var(--gold-bright)" : "var(--dim)",
          }}
        >
          {iv}
        </button>
      ))}
    </div>
  );
}

function strengthWord(strength: string): string {
  return strength === "mazboot" ? "MAZBOOT" : strength === "medium" ? "THEEK" : "KAMZOR";
}

function winPctColor(winPct: number | null): string {
  return winPct == null ? "var(--dim)" : winPct >= 55 ? "var(--buy)" : winPct >= 50 ? "var(--wait)" : "var(--sell)";
}


// ---------------------------------------------------------------------------
// NEWS contract — wahi defensive usool. Event ke dono scenario (zyada/kam),
// aur actual ke baad binary + forex dono ke signals, ek hi card par aate
// hain. Jo server ne nahi diya, client usey invent nahi karta.
// ---------------------------------------------------------------------------

type Impact = "high" | "medium" | "low";
type PairScenario = { pair: string; higher: Dir | null; lower: Dir | null; higherText: string | null; lowerText: string | null; expectedMove: string | null };
type NewsBinarySignal = {
  pair: string;
  dir1m: Dir | null;
  dir5m: Dir | null;
  entryAt: string | null;
  confirmAt: string | null;
  confidence: number | null;
  confidenceLabel: string | null;
  note: string | null;
};
type NewsForexSignal = { pair: string; plan: ForexPlan; priceDecimals: number; confidence: number | null; confidenceLabel: string | null };
type NewsVerdict = {
  phase: "waiting_first_candle" | "confirmed" | "weak" | "unknown";
  text: string | null;
  surprise: string | null;
  firstCandleCloseAt: string | null;
  entryAt: string | null;
  confidence: number | null;
  confidenceLabel: string | null;
  binary: NewsBinarySignal[];
  forex: NewsForexSignal[];
  feedLagNote: string | null;
};
type NewsEvent = {
  id: string;
  time: string | null;
  title: string;
  currency: string | null;
  impact: Impact;
  affectedPairs: string[];
  forecast: string | null;
  previous: string | null;
  actual: string | null;
  scenarioHigher: string | null;
  scenarioLower: string | null;
  pairScenarios: PairScenario[];
  expectedMove: string | null;
  blackoutStart: string | null;
  blackoutEnd: string | null;
  verdict: NewsVerdict | null;
  releasedFlag: boolean | null;
  scenarioTexts: { pair: string; text: string; expectedMove: string | null }[];
  surpriseText: string | null;
  nextReason: string | null;
  newsCandle: NewsCandleBlock | null;
  nextCandle: NewsCandleBlock | null;
  feedLagNote: string | null;
};
type NewsData = {
  unavailable: boolean;
  error: string | null;
  events: NewsEvent[];
  nextEvent: NewsEvent | null;
  asOf: string | null;
  source: string | null;
  blackout: { event: string | null; until: string | null; currency: string | null } | null;
  feedLagNote: string | null;
  demo?: boolean;
};

function normImpact(v: unknown): Impact {
  const s = (typeof v === "string" ? v : typeof v === "number" ? String(v) : "").toLowerCase();
  if (s.includes("high") || s.includes("red") || s === "3" || s.includes("zyada") || s.includes("bara")) return "high";
  if (s.includes("med") || s.includes("orange") || s.includes("amber") || s === "2") return "medium";
  return "low";
}

function fmtFeedValue(v: unknown): string | null {
  if (v == null || v === "") return null;
  if (typeof v === "string") return v.trim() || null;
  if (typeof v === "number") return String(v);
  const o = asObj(v);
  const n = pNum(o, "value", "n");
  const unit = pStr(o, "unit", "suffix") ?? "";
  return n == null ? pStr(o, "text", "label") : `${n}${unit}`;
}

function expectedMoveText(v: unknown): string | null {
  if (v == null) return null;
  if (typeof v === "string") return v.trim() || null;
  if (typeof v === "number") return `~${v} pips`;
  const o = asObj(v);
  const direct = pStr(o, "text", "label", "note", "summary");
  if (direct) return direct;
  const min = pNum(o, "minPips", "min");
  const max = pNum(o, "maxPips", "max");
  const pips = pNum(o, "pips", "movePips", "expectedPips");
  const unit = pStr(o, "unit") ?? "pips";
  if (min != null && max != null) return `${min}–${max} ${unit}`;
  if (pips != null) return `~${pips} ${unit}`;
  return null;
}

function scenarioDirOf(v: unknown): { dir: Dir | null; text: string | null } {
  if (typeof v === "string") {
    const d = parseDir(v);
    return { dir: d, text: d ? null : v.trim() || null };
  }
  const o = asObj(v);
  return { dir: parseDir(pick(o, "direction", "dir", "side")), text: pStr(o, "text", "note", "label") };
}

function normPairScenarios(ev: Raw, scenario: Raw, affected: string[]): PairScenario[] {
  const rows =
    pArr(ev, "pairScenarios", "scenarios", "perPair", "pairs").length > 0
      ? pArr(ev, "pairScenarios", "scenarios", "perPair", "pairs")
      : pArr(scenario, "pairs", "perPair", "pairScenarios", "rows");
  const out: PairScenario[] = [];
  for (const r of rows) {
    const o = asObj(r);
    const pair = pStr(o, "pair", "symbol", "name");
    if (!pair) continue;
    const hi = scenarioDirOf(pick(o, "higher", "ifHigher", "above", "zyada", "higherDirection", "beat", "stronger"));
    const lo = scenarioDirOf(pick(o, "lower", "ifLower", "below", "kam", "lowerDirection", "miss", "weaker"));
    out.push({
      pair,
      higher: hi.dir ?? parseDir(pick(o, "higherDirection")),
      lower: lo.dir ?? parseDir(pick(o, "lowerDirection")),
      higherText: hi.text,
      lowerText: lo.text,
      expectedMove: expectedMoveText(pick(o, "expectedMove", "move", "expectedPips")),
    });
  }
  // Scenario object pair-keyed map bhi ho sakta hai: {"EUR/USD": {higher:..., lower:...}}
  if (out.length === 0) {
    for (const [k, v] of Object.entries(scenario)) {
      const o = asObj(v);
      if (!hasKeys(o) || !/[A-Z]{3}/.test(k)) continue;
      const hi = scenarioDirOf(pick(o, "higher", "ifHigher", "above", "zyada"));
      const lo = scenarioDirOf(pick(o, "lower", "ifLower", "below", "kam"));
      if (hi.dir || lo.dir || hi.text || lo.text)
        out.push({ pair: k, higher: hi.dir, lower: lo.dir, higherText: hi.text, lowerText: lo.text, expectedMove: expectedMoveText(pick(o, "expectedMove")) });
    }
  }
  void affected;
  return out;
}

function decimalsFor(symbol: string): number {
  if (/^BTC/.test(symbol)) return 2;
  if (/^(ETH|SOL)/.test(symbol)) return 2;
  if (symbol.startsWith("XAU") || symbol === "DXY") return 2;
  if (symbol.startsWith("XAG")) return 3;
  if (symbol.includes("JPY")) return 3;
  return 5;
}

function normNewsBinary(raw: unknown, fallbackPair: string | null): NewsBinarySignal[] {
  const list = Array.isArray(raw) ? raw : hasKeys(asObj(raw)) ? [raw] : [];
  const out: NewsBinarySignal[] = [];
  for (const r of list) {
    const o = asObj(r);
    const pair = pStr(o, "pair", "symbol") ?? fallbackPair;
    if (!pair) continue;
    const one = asObj(pick(o, "1m", "m1", "oneMinute"));
    const five = asObj(pick(o, "5m", "m5", "fiveMinute"));
    const base = parseDir(pick(o, "direction", "dir", "side"));
    const iv = normInterval(pick(o, "interval", "timeframe"), "");
    const dir1m =
      parseDir(pick(o, "dir1m", "direction1m", "signal1m")) ?? parseDir(pick(one, "direction", "dir")) ?? (iv === "5m" ? null : base);
    const dir5m =
      parseDir(pick(o, "dir5m", "direction5m", "signal5m")) ?? parseDir(pick(five, "direction", "dir")) ?? (iv === "1m" ? null : base);
    const conf = normConfidence(o);
    out.push({
      pair,
      dir1m,
      dir5m,
      entryAt: pIso(o, "entryAt", "entryTime", "nextCandleAt") ?? pIso(five, "entryAt") ?? pIso(one, "entryAt"),
      confirmAt: pIso(o, "confirmAt", "confirmedAt", "firstCandleCloseAt"),
      confidence: conf.pct,
      confidenceLabel: conf.label,
      note: pStr(o, "note", "reason", "message"),
    });
  }
  return out;
}

function normNewsForex(raw: unknown, fallbackPair: string | null): NewsForexSignal[] {
  const list = Array.isArray(raw) ? raw : hasKeys(asObj(raw)) ? [raw] : [];
  const out: NewsForexSignal[] = [];
  for (const r of list) {
    const o = asObj(r);
    const pair = pStr(o, "pair", "symbol") ?? fallbackPair;
    if (!pair) continue;
    const planRaw = pick(o, "forexPlan", "plan", "tradePlan") ?? o;
    const plan = normForexPlan(planRaw, pair, parseDir(pick(o, "direction", "side")));
    if (!plan) continue;
    const conf = normConfidence(o);
    out.push({
      pair,
      plan,
      priceDecimals: pNum(o, "priceDecimals", "decimals") ?? decimalsFor(pair),
      confidence: conf.pct,
      confidenceLabel: conf.label,
    });
  }
  return out;
}

function normVerdict(ev: Raw, affected: string[]): NewsVerdict | null {
  const rawV = pick(ev, "verdict", "postNews", "afterNews", "result", "postNewsVerdict", "signalAfter");
  const v = asObj(rawV);
  const binaryRaw = pick(v, "binary", "binarySignals", "binarySignal") ?? pick(ev, "binarySignal", "binarySignals");
  const forexRaw = pick(v, "forex", "forexSignals", "forexSignal", "forexPlan") ?? pick(ev, "forexSignal", "forexSignals");
  if (!hasKeys(v) && binaryRaw == null && forexRaw == null && typeof rawV !== "string") return null;
  const fallbackPair = pStr(v, "pair", "symbol") ?? affected[0] ?? null;
  const word = (pStr(v, "phase", "status", "state", "decision") ?? "").toUpperCase();
  const text = typeof rawV === "string" ? rawV : pStr(v, "text", "message", "reason", "summary", "note");
  const clear = pBool(v, "clear", "isClear", "confirmed");
  const weakWord = /WEAK|KAMZOR|CHHOTA|SMALL|NO_MOVE|NO CLEAR|SAAF NAHI|WICK|SKIP/.test(word) ||
    (text != null && /koi saaf move nahi|kamzor signal|chhorna behtar/i.test(text));
  const phase: NewsVerdict["phase"] = /WAIT|FIRST|PEHLI|PENDING|SPIKE/.test(word)
    ? "waiting_first_candle"
    : weakWord || clear === false
      ? "weak"
      : /CONFIRM|CLEAR|LIVE|READY|STRONG/.test(word) || clear === true
        ? "confirmed"
        : binaryRaw != null || forexRaw != null
          ? "confirmed"
          : "unknown";
  const conf = normConfidence(v);
  // Verdict khud ek hi pair ka signal ho sakta hai (direction + plan top par)
  const binary = normNewsBinary(binaryRaw, fallbackPair);
  if (binary.length === 0 && parseDir(pick(v, "direction")) && fallbackPair) {
    binary.push(...normNewsBinary([{ ...v, pair: fallbackPair }], fallbackPair));
  }
  return {
    phase,
    text,
    surprise: pStr(v, "surprise", "surpriseText", "surpriseLabel") ?? pStr(ev, "surprise"),
    firstCandleCloseAt: pIso(v, "firstCandleCloseAt", "confirmAt", "confirmationAt", "candleCloseAt") ?? pIso(ev, "firstCandleCloseAt", "confirmAt"),
    entryAt: pIso(v, "entryAt", "entryTime", "nextCandleAt"),
    confidence: conf.pct,
    confidenceLabel: conf.label,
    binary,
    forex: normNewsForex(forexRaw, fallbackPair),
    feedLagNote: pStr(v, "feedLagNote", "feedLag", "lagNote", "delayNote"),
  };
}

// Real getNews shape: signals[] har main pair ke liye, har ek mein
// newsCandle + nextCandle (binary1m/binary5m legs + forex plan).
function blocksFromRealSignals(ev: Raw): {
  newsCandle: NewsCandleBlock | null;
  nextCandle: NewsCandleBlock | null;
  scenarioTexts: { pair: string; text: string; expectedMove: string | null }[];
  surpriseText: string | null;
  nextReason: string | null;
  nextAvailable: boolean;
} {
  const signals = pArr(ev, "signals").map(asObj).filter(hasKeys);
  const empty = { newsCandle: null, nextCandle: null, scenarioTexts: [], surpriseText: null, nextReason: null, nextAvailable: false };
  if (signals.length === 0) return empty;
  const confOf = (leg: Raw) => {
    const c = asObj(pick(leg, "confidence"));
    const level = pStr(c, "level");
    return {
      label: level === "mazboot" ? "Mazboot" : level === "medium" ? "Theek" : level ? "Kamzor" : null,
      reasons: pArr(c, "reasons").filter((x): x is string => typeof x === "string"),
    };
  };
  const binaryRow = (pair: string, block: Raw): NewsBinarySignal | null => {
    const m1 = asObj(pick(block, "binary1m"));
    const m5 = asObj(pick(block, "binary5m"));
    if (!hasKeys(m1) && !hasKeys(m5)) return null;
    const c5 = confOf(m5);
    const c1 = confOf(m1);
    return {
      pair,
      dir1m: parseDir(pick(m1, "direction")),
      dir5m: parseDir(pick(m5, "direction")),
      entryAt: pIso(m1, "entryAt") ?? pIso(m5, "entryAt"),
      confirmAt: null,
      confidence: null,
      confidenceLabel: c5.label ?? c1.label,
      note: [...c1.reasons, ...c5.reasons].join(" ") || pStr(m5, "note"),
    };
  };
  const forexRow = (pair: string, block: Raw): NewsForexSignal | null => {
    const planRaw = asObj(pick(block, "forex"));
    if (!hasKeys(planRaw)) return null;
    const plan = normForexPlan(
      { ...planRaw, reason: pStr(planRaw, "entryNote"), invalidation: pStr(planRaw, "invalidationReason"), invalidationPrice: pNum(planRaw, "invalidation") },
      pair,
      parseDir(pick(planRaw, "direction")),
    );
    return plan ? { pair, plan, priceDecimals: decimalsFor(pair), confidence: null, confidenceLabel: null } : null;
  };
  const makeBlock = (key: "newsCandle" | "nextCandle", onlyAvailable: boolean): NewsCandleBlock | null => {
    const binary: NewsBinarySignal[] = [];
    const forex: NewsForexSignal[] = [];
    let note: string | null = null;
    let slNote: string | null = null;
    for (const sig of signals) {
      const pair = pStr(sig, "symbol", "pair");
      const block = asObj(pick(sig, key));
      if (!pair || !hasKeys(block)) continue;
      if (onlyAvailable && pBool(block, "available") === false) continue;
      const b = binaryRow(pair, block);
      if (b) binary.push(b);
      const f = forexRow(pair, block);
      if (f) forex.push(f);
      note ??= pStr(block, "riskFlag");
      slNote ??= pStr(asObj(pick(block, "forex")), "slBasis");
    }
    if (binary.length === 0 && forex.length === 0) return null;
    const labels = binary.map((b) => b.confidenceLabel).filter(Boolean);
    return {
      binary, forex,
      confidence: null,
      confidenceLabel: labels.includes("Mazboot") && key === "nextCandle" ? "Mazboot" : labels[0] ?? null,
      note: key === "newsCandle" ? null : note,
      slNote,
      candleAt: binary[0]?.entryAt ?? null,
      weak: key === "nextCandle" && binary.length > 0 && binary.every((b) => b.confidenceLabel === "Kamzor"),
    };
  };
  const firstNext = asObj(pick(signals[0] ?? {}, "nextCandle"));
  const surprise = asObj(pick(firstNext, "surprise"));
  return {
    newsCandle: makeBlock("newsCandle", false),
    nextCandle: makeBlock("nextCandle", true),
    scenarioTexts: signals
      .map((sig) => ({
        pair: pStr(sig, "symbol", "pair") ?? "",
        text: pStr(sig, "scenario") ?? "",
        expectedMove: pNum(sig, "expectedMovePips") != null ? `~${pNum(sig, "expectedMovePips")} pips` : null,
      }))
      .filter((x) => x.pair && x.text),
    surpriseText: hasKeys(surprise)
      ? `Surprise: ${pStr(surprise, "size") ?? ""}${pStr(surprise, "directionNote") ? ` — ${pStr(surprise, "directionNote")}` : ""}`
      : null,
    nextReason: pStr(firstNext, "reason"),
    nextAvailable: signals.some((sig) => pBool(asObj(pick(sig, "nextCandle")), "available") === true),
  };
}

function normNewsEvent(rawIn: unknown, i: number): NewsEvent | null {
  const ev = asObj(rawIn);
  if (!hasKeys(ev)) return null;
  const title = pStr(ev, "title", "event", "name", "headline") ?? "News event";
  const time = pIso(ev, "time", "at", "eventTime", "releaseAt", "date", "timestamp", "scheduledAt");
  const affected = pArr(ev, "affectedPairs", "pairs", "affected", "symbols").filter(
    (x): x is string => typeof x === "string" && x.trim().length > 0,
  );
  const scenario = asObj(pick(ev, "scenario", "scenariosText", "whatIf"));
  const blackout = asObj(pick(ev, "blackout", "blackoutWindow"));
  const real = blocksFromRealSignals(ev);
  return {
    id: pStr(ev, "id") ?? `${title}|${time ?? i}`,
    time,
    title,
    currency: pStr(ev, "currency", "ccy", "country"),
    impact: normImpact(pick(ev, "impact", "importance", "level")),
    affectedPairs: affected,
    forecast: fmtFeedValue(pick(ev, "forecast", "consensus", "expected")),
    previous: fmtFeedValue(pick(ev, "previous", "prior", "prev")),
    actual: fmtFeedValue(pick(ev, "actual", "released", "value")),
    scenarioHigher:
      pStr(scenario, "higher", "ifHigher", "above", "zyada", "beat", "stronger", "higherText") ??
      pStr(ev, "scenarioHigher", "ifHigher", "higherScenario"),
    scenarioLower:
      pStr(scenario, "lower", "ifLower", "below", "kam", "miss", "weaker", "lowerText") ??
      pStr(ev, "scenarioLower", "ifLower", "lowerScenario"),
    pairScenarios: normPairScenarios(ev, scenario, affected),
    expectedMove: expectedMoveText(pick(ev, "expectedMove", "moveEstimate", "expectedPips") ?? pick(scenario, "expectedMove")),
    blackoutStart: pIso(ev, "blackoutStart", "blackoutFrom") ?? pIso(blackout, "start", "from", "startsAt"),
    blackoutEnd: pIso(ev, "blackoutEnd", "blackoutUntil", "safeAt") ?? pIso(blackout, "end", "until", "endsAt"),
    verdict: normVerdict(ev, affected),
    releasedFlag: pBool(ev, "released"),
    scenarioTexts: real.scenarioTexts,
    surpriseText: real.surpriseText,
    nextReason: real.nextReason,
    newsCandle: real.newsCandle ?? normCandleBlock(
      pick(ev, "newsCandle", "releaseCandle", "firstCandle", "spikeCandle") ??
        pick(asObj(pick(ev, "verdict", "postNews")), "newsCandle", "firstCandle"),
      affected,
    ),
    nextCandle: real.nextCandle ?? normCandleBlock(
      pick(ev, "nextCandle", "agliCandle", "confirmedCandle", "secondCandle") ??
        pick(asObj(pick(ev, "verdict", "postNews")), "nextCandle", "agliCandle"),
      affected,
    ),
    feedLagNote: pStr(ev, "feedLagNote", "feedLag", "lagNote", "delayNote"),
  };
}

function normNewsData(body: Raw): NewsData {
  const root = hasKeys(asObj(pick(body, "data"))) ? asObj(pick(body, "data")) : body;
  const events = pArr(root, "events", "calendar", "news", "items")
    .map((e, i) => normNewsEvent(e, i))
    .filter((e): e is NewsEvent => e != null)
    .sort((a, b) => (msOf(a.time) || 0) - (msOf(b.time) || 0));
  const nextRaw = pick(root, "nextEvent", "upcoming", "next");
  const blackoutRaw = asObj(pick(root, "blackout", "activeBlackout", "newsBlackout"));
  const blackoutActive = hasKeys(blackoutRaw) && pBool(blackoutRaw, "active", "isBlackout") !== false;
  return {
    unavailable:
      (pBool(root, "unavailable", "feedUnavailable", "failed") ?? false) || pBool(root, "available") === false ||
      (body.ok === false && events.length === 0),
    error: pStr(root, "error", "message") ?? pStr(body, "error"),
    events,
    nextEvent: nextRaw ? normNewsEvent(nextRaw, 999) : null,
    asOf: pIso(root, "asOf", "fetchedAt", "updatedAt", "serverTime"),
    source: pStr(root, "source", "feed"),
    blackout: blackoutActive
      ? {
          event: pStr(blackoutRaw, "event", "title", "name"),
          until: pIso(blackoutRaw, "until", "endsAt", "safeAt", "blackoutUntil"),
          currency: pStr(blackoutRaw, "currency", "ccy"),
        }
      : null,
    feedLagNote: pStr(root, "feedLagNote", "feedLag", "lagNote", "delayNote", "actualLagNote"),
  };
}

// News action ka naam server agent ke paas hai; dispatcher unknown action par
// saaf 400 "Unknown action." deta hai, is liye aam naam bari bari try hote
// hain aur jo chal jaye wo yaad rehta hai. Koi bhi na chale to imaandar
// "news data nahi aaya" — nakli calendar kabhi nahi.
let discoveredNewsAction: string | null = null;
const NEWS_ACTION_CANDIDATES = ["getNews", "newsCalendar", "getNewsCalendar", "economicCalendar", "news", "getCalendar"];

async function fetchNews(args: { key: string; deviceId: string }): Promise<NewsData> {
  const names = discoveredNewsAction ? [discoveredNewsAction] : NEWS_ACTION_CANDIDATES;
  for (const name of names) {
    let r = await callRaw(name, { ...args, days: 2, includeLow: true, signalsWithinHours: 48 });
    const err = pStr(r.body, "error") ?? "";
    if (r.status === 400 && /unknown action/i.test(err)) continue;
    if (r.status === 400) {
      // Shayad action key/deviceId nahi leta — ek dafa khaali args se bhi
      r = await callRaw(name, {});
      if (r.status === 400 && /unknown action/i.test(pStr(r.body, "error") ?? "")) continue;
    }
    discoveredNewsAction = name;
    if (r.status >= 500) {
      return { unavailable: true, error: `Server se news nahi aayi (HTTP ${r.status}).`, events: [], nextEvent: null, asOf: null, source: null, blackout: null, feedLagNote: null };
    }
    return normNewsData(r.body);
  }
  return {
    unavailable: true,
    error: "Server par news action abhi available nahi hai.",
    events: [],
    nextEvent: null,
    asOf: null,
    source: null,
    blackout: null,
    feedLagNote: null,
  };
}

// Ek candle ka mukammal block: binary rows + forex rows + confidence.
// NEWS CANDLE (release wali, sab se zyada risk) aur AGLI CANDLE (pehli band
// honay ke baad, dono mein mazboot) — dono ka yehi shape hai.
type NewsCandleBlock = {
  binary: NewsBinarySignal[];
  forex: NewsForexSignal[];
  confidence: number | null;
  confidenceLabel: string | null;
  note: string | null;
  slNote: string | null;
  candleAt: string | null;
  weak: boolean;
};

function normCandleBlock(raw: unknown, affected: string[]): NewsCandleBlock | null {
  const o = asObj(raw);
  if (!hasKeys(o)) return null;
  const fallbackPair = pStr(o, "pair", "symbol") ?? affected[0] ?? null;
  const binary = normNewsBinary(pick(o, "binary", "binarySignals", "binarySignal"), fallbackPair);
  const forex = normNewsForex(pick(o, "forex", "forexSignals", "forexSignal", "forexPlan"), fallbackPair);
  if (binary.length === 0 && forex.length === 0 && parseDir(pick(o, "direction")) && fallbackPair) {
    binary.push(...normNewsBinary([{ ...o, pair: fallbackPair }], fallbackPair));
  }
  if (binary.length === 0 && forex.length === 0) return null;
  const conf = normConfidence(o);
  const word = (pStr(o, "phase", "status", "strength") ?? "").toUpperCase();
  return {
    binary,
    forex,
    confidence: conf.pct ?? binary[0]?.confidence ?? forex[0]?.confidence ?? null,
    confidenceLabel: conf.label ?? binary[0]?.confidenceLabel ?? null,
    note: pStr(o, "note", "reason", "message", "text"),
    slNote: pStr(o, "slNote", "stopLossNote", "slReason", "wideSlNote"),
    candleAt: pIso(o, "candleAt", "entryAt", "time", "startsAt"),
    weak: /WEAK|KAMZOR/.test(word) || (pBool(o, "weak", "isWeak") ?? false),
  };
}

// ---------------------------------------------------------------------------
// Candlestick chart (TradingView style): band (closed) candles saaf bhari
// hui, aakhri LIVE candle khaali (hollow) + safed border + "LIVE" tag ke
// saath, neeche har candle ka time, live price ki dashed line, EMA 9/21,
// S/R lines, aur Supply/Demand (Seller/Buyer) zone bands.
// ---------------------------------------------------------------------------

function Chart({
  candles,
  emaFast,
  emaSlow,
  supports,
  resistances,
  zones,
  livePrice,
  hasForming,
  decimals,
  entryTimeMs,
  dirColor,
  entryPending,
  showTrade = true,
  planLevels = [],
}: {
  candles: Candle[];
  emaFast: (number | null)[];
  emaSlow: (number | null)[];
  supports: number[];
  resistances: number[];
  zones: { demand: ZoneBand[]; supply: ZoneBand[] };
  livePrice: number;
  hasForming: boolean;
  decimals: number;
  entryTimeMs: number;
  dirColor: string;
  entryPending: boolean;
  // Forex/NO TRADE par trade-candle highlight nahi banta; forex par is ki
  // jagah entry/SL/TP ki lines aati hain.
  showTrade?: boolean;
  planLevels?: { label: string; price: number; color: string }[];
}) {
  const W = 720;
  const H = 340;
  const PAD_R = 64;
  const PAD_T = 30;
  const PAD_B = 40;
  const plotW = W - PAD_R;
  const plotH = H - PAD_T - PAD_B;
  if (candles.length === 0) return null;

  let min = Math.min(...candles.map((c) => c.l));
  let max = Math.max(...candles.map((c) => c.h));
  for (const s of supports) if (s > min * 0.98 && s < max) min = Math.min(min, s);
  for (const r of resistances) if (r < max * 1.02 && r > min) max = Math.max(max, r);
  for (const z of [...zones.demand, ...zones.supply]) {
    if (z.top > min && z.top < max * 1.03) max = Math.max(max, z.top);
    if (z.bottom < max && z.bottom > min * 0.97) min = Math.min(min, z.bottom);
  }
  for (const lv of planLevels) { min = Math.min(min, lv.price); max = Math.max(max, lv.price); }
  const span = max - min || 1;
  min -= span * 0.06;
  max += span * 0.06;
  const y = (p: number) => PAD_T + ((max - p) / (max - min)) * plotH;
  // Agar trade wali candle abhi feed mein nahi aayi (entryPending), us ke liye
  // right side par ek khaali slot rakha jata hai — wahi us candle ki jagah hai.
  const slots = candles.length + (showTrade && entryPending ? 1 : 0);
  const step = plotW / slots;
  const bodyW = Math.max(2, step * 0.62);

  const emaPts = (arr: (number | null)[]) =>
    arr
      .map((v, i) => (v == null ? null : `${(i * step + step / 2).toFixed(1)},${y(v).toFixed(1)}`))
      .filter(Boolean)
      .join(" ");

  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => max - f * (max - min));
  const lastIdx = candles.length - 1;
  const formingIdx = hasForming ? lastIdx : -1;
  const lastClosedIdx = hasForming ? lastIdx - 1 : lastIdx;
  // Trade wali candle = wo candle jo entry time (entryAt) par khuli — aam tor
  // par yehi LIVE/forming candle hoti hai. Chart par isey alag highlight
  // kiya jata hai taake user ko dhundna na pare.
  const foundEntryIdx = candles.findIndex((c) => c.t === entryTimeMs);
  const entryIdx = !showTrade ? -1 : foundEntryIdx >= 0 ? foundEntryIdx : entryPending ? candles.length : formingIdx;
  // One label owns the right edge (entry, else forming, else last closed).
  // Labelling all three put three times on top of each other at 360px, and
  // the regular ticks keep clear of it.
  const edgeIdx = entryIdx >= 0 && entryIdx <= lastIdx ? entryIdx : formingIdx >= 0 ? formingIdx : lastClosedIdx;
  // A pending entry slot draws its own time, so the axis gives up that spot.
  const showTime = (i: number) => (i === edgeIdx && !entryPending) || (i % 15 === 0 && i > 0 && edgeIdx - i > 9);
  const zoneInRange = (z: ZoneBand) => z.top >= min && z.bottom <= max;

  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label="Price chart — band candles, live candle, EMA, support resistance aur buyer seller zones ke saath">
      {ticks.map((p, i) => (
        <g key={i}>
          <line x1={0} x2={plotW} y1={y(p)} y2={y(p)} stroke="var(--border)" strokeWidth={0.5} strokeDasharray="2 4" />
          <text x={plotW + 6} y={y(p) + 4} fontSize={11} fill="var(--dim)" fontFamily="var(--font-mono)">
            {fmtPrice(p, decimals)}
          </text>
        </g>
      ))}

      {/* Supply / Demand zone bands — peeche, taake candles upar saaf dikhen */}
      {zones.supply.filter(zoneInRange).map((z, i) => (
        <g key={`zs${i}`}>
          <rect x={0} y={y(z.top)} width={plotW} height={Math.max(3, y(z.bottom) - y(z.top))} fill="var(--sell)" opacity={0.13} />
          <line x1={0} x2={plotW} y1={y(z.top)} y2={y(z.top)} stroke="var(--sell)" strokeWidth={0.8} opacity={0.6} />
          <line x1={0} x2={plotW} y1={y(z.bottom)} y2={y(z.bottom)} stroke="var(--sell)" strokeWidth={0.8} opacity={0.6} />
          <text x={4} y={y(z.top) + 12} fontSize={10.5} fontWeight={700} fill="var(--sell)" fontFamily="var(--font-mono)">
            SELLER ZONE · Supply {fmtPrice(z.bottom, decimals)}–{fmtPrice(z.top, decimals)}
          </text>
        </g>
      ))}
      {zones.demand.filter(zoneInRange).map((z, i) => (
        <g key={`zd${i}`}>
          <rect x={0} y={y(z.top)} width={plotW} height={Math.max(3, y(z.bottom) - y(z.top))} fill="var(--buy)" opacity={0.13} />
          <line x1={0} x2={plotW} y1={y(z.top)} y2={y(z.top)} stroke="var(--buy)" strokeWidth={0.8} opacity={0.6} />
          <line x1={0} x2={plotW} y1={y(z.bottom)} y2={y(z.bottom)} stroke="var(--buy)" strokeWidth={0.8} opacity={0.6} />
          <text x={4} y={y(z.bottom) - 4} fontSize={10.5} fontWeight={700} fill="var(--buy)" fontFamily="var(--font-mono)">
            BUYER ZONE · Demand {fmtPrice(z.bottom, decimals)}–{fmtPrice(z.top, decimals)}
          </text>
        </g>
      ))}

      {/* TRADE wali candle ka highlight column — baqi chart se alag saaf dikhe */}
      {entryIdx >= 0 && (
        <g>
          <rect
            x={entryIdx * step}
            y={PAD_T}
            width={step}
            height={plotH}
            fill={dirColor}
            opacity={0.14}
            stroke={dirColor}
            strokeWidth={1.4}
            strokeDasharray="5 3"
          />
          <text
            x={entryIdx * step + step / 2}
            y={PAD_T - 18}
            fontSize={12}
            fontWeight={800}
            fill={dirColor}
            fontFamily="var(--font-mono)"
            textAnchor="middle"
          >
            ▼ TRADE WALI CANDLE
          </text>
          <circle
            className="signal-dot"
            cx={entryIdx * step + step / 2}
            cy={PAD_T - 6}
            r={4}
            fill={dirColor}
            stroke="#ffffff"
            strokeWidth={1.2}
          />
          {entryPending && (
            <>
              <text
                x={entryIdx * step + step / 2}
                y={PAD_T + plotH / 2}
                fontSize={11}
                fontWeight={700}
                fill={dirColor}
                fontFamily="var(--font-mono)"
                textAnchor="middle"
              >
                abhi banegi
              </text>
              <text
                x={entryIdx * step + step / 2}
                y={PAD_T + plotH + 16}
                fontSize={12}
                fontWeight={700}
                fill={dirColor}
                fontFamily="var(--font-mono)"
                textAnchor="end"
              >
                {fmtTime(new Date(entryTimeMs).toISOString())}
              </text>
            </>
          )}
        </g>
      )}

      {resistances
        .filter((r) => r >= min && r <= max)
        .map((r, i) => (
          <g key={`r${i}`}>
            <line x1={0} x2={plotW} y1={y(r)} y2={y(r)} stroke="var(--sell)" strokeWidth={1.2} strokeDasharray="7 4" opacity={0.85} />
            <text x={plotW - 4} y={y(r) - 5} fontSize={11} fontWeight={600} fill="var(--sell)" fontFamily="var(--font-mono)" textAnchor="end">
              R {fmtPrice(r, decimals)}
            </text>
          </g>
        ))}
      {supports
        .filter((s) => s >= min && s <= max)
        .map((s, i) => (
          <g key={`s${i}`}>
            <line x1={0} x2={plotW} y1={y(s)} y2={y(s)} stroke="var(--buy)" strokeWidth={1.2} strokeDasharray="7 4" opacity={0.85} />
            <text x={plotW - 4} y={y(s) + 15} fontSize={11} fontWeight={600} fill="var(--buy)" fontFamily="var(--font-mono)" textAnchor="end">
              S {fmtPrice(s, decimals)}
            </text>
          </g>
        ))}

      {/* Forex plan: ENTRY / SL / TP1 / TP2 */}
      {planLevels.filter((lv) => lv.price >= min && lv.price <= max).map((lv) => (
        <g key={lv.label}>
          <line x1={0} x2={plotW} y1={y(lv.price)} y2={y(lv.price)} stroke={lv.color} strokeWidth={lv.label === "ENTRY" ? 1.8 : 1.3} strokeDasharray={lv.label === "ENTRY" ? undefined : "8 4"} />
          <rect x={4} y={y(lv.price) - 10} width={86} height={18} rx={4} fill={lv.color} />
          <text x={9} y={y(lv.price) + 3.5} fontSize={11} fontWeight={800} fill="#0a0e14" fontFamily="var(--font-mono)">
            {lv.label} {fmtPrice(lv.price, decimals)}
          </text>
        </g>
      ))}

      {/* Live price ki dashed line + right side price tag */}
      {livePrice >= min && livePrice <= max && (
        <g>
          <line x1={0} x2={plotW} y1={y(livePrice)} y2={y(livePrice)} stroke="#e8edf4" strokeWidth={0.9} strokeDasharray="3 3" opacity={0.55} />
          <rect x={plotW + 2} y={y(livePrice) - 9} width={PAD_R - 4} height={18} rx={3} fill="#e8edf4" />
          <text x={plotW + 2 + (PAD_R - 4) / 2} y={y(livePrice) + 4} fontSize={10.5} fontWeight={700} fill="#0a0e14" fontFamily="var(--font-mono)" textAnchor="middle">
            {fmtPrice(livePrice, decimals)}
          </text>
        </g>
      )}

      {candles.map((c, i) => {
        const x = i * step + step / 2;
        const up = c.c >= c.o;
        const col = up ? "var(--buy)" : "var(--sell)";
        const forming = i === formingIdx;
        const isEntry = i === entryIdx;
        const top = y(Math.max(c.o, c.c));
        const height = Math.max(1.4, Math.abs(y(c.o) - y(c.c)));
        return (
          <g key={c.t}>
            <title>
              {fmtTime(new Date(c.t).toISOString())} candle · O {fmtPrice(c.o, decimals)} · H {fmtPrice(c.h, decimals)} · L{" "}
              {fmtPrice(c.l, decimals)} · C {fmtPrice(c.c, decimals)} ·{" "}
              {isEntry ? "TRADE WALI CANDLE — isi par trade lagani hai" : forming ? "LIVE — abhi chal rahi hai" : "band ho chuki"}
            </title>
            <line x1={x} x2={x} y1={y(c.h)} y2={y(c.l)} stroke={isEntry ? dirColor : col} strokeWidth={isEntry ? 2.4 : forming ? 1.6 : 1.2} />
            {isEntry ? (
              <rect
                x={x - bodyW / 2 - 1.5}
                y={top - 1.5}
                width={bodyW + 3}
                height={height + 3}
                fill={col}
                fillOpacity={0.35}
                stroke={dirColor}
                strokeWidth={2.6}
              />
            ) : forming ? (
              <rect x={x - bodyW / 2} y={top} width={bodyW} height={height} fill={col} fillOpacity={0.25} stroke="#ffffff" strokeWidth={1.4} />
            ) : (
              <rect x={x - bodyW / 2} y={top} width={bodyW} height={height} fill={col} />
            )}
            {isEntry ? (
              <text x={x} y={Math.max(11, y(c.h) - 6)} fontSize={11} fontWeight={800} fill={dirColor} fontFamily="var(--font-mono)" textAnchor="middle">
                ★ TRADE
              </text>
            ) : (
              forming && (
                <text x={x} y={Math.max(11, y(c.h) - 6)} fontSize={11} fontWeight={700} fill="#ffffff" fontFamily="var(--font-mono)" textAnchor="middle">
                  ● LIVE
                </text>
              )
            )}
            {showTime(i) && (
              <text
                x={x}
                y={PAD_T + plotH + 16}
                fontSize={isEntry ? 12 : 10.5}
                fontWeight={isEntry || forming ? 700 : 400}
                fill={isEntry ? dirColor : forming ? "#ffffff" : "var(--dim)"}
                fontFamily="var(--font-mono)"
                textAnchor={i === edgeIdx ? "end" : "middle"}
              >
                {fmtTime(new Date(c.t).toISOString())}
              </text>
            )}
          </g>
        );
      })}
      <polyline points={emaPts(emaFast)} fill="none" stroke="#38bdf8" strokeWidth={1.3} opacity={0.9} />
      <polyline points={emaPts(emaSlow)} fill="none" stroke="#f59e0b" strokeWidth={1.3} opacity={0.9} />
      {candles[lastIdx] && (
        <circle cx={lastIdx * step + step / 2} cy={y(candles[lastIdx].c)} r={3.4} fill="#fff" stroke="var(--bg)" strokeWidth={1.4} />
      )}
      <text x={4} y={H - 4} fontSize={10.5} fill="var(--dim)" fontFamily="var(--font-mono)">
        {showTrade ? "★ TRADE = trade wali candle · bhari = band candle · khaali = LIVE" : planLevels.length ? "Entry, SL aur targets chart par · bhari = band candle · khaali = LIVE" : "Bhari = band candle · khaali = LIVE candle"}
      </text>
    </svg>
  );
}


// ---------------------------------------------------------------------------
// Signal ring: countdown ghari ke saath direction arrow (reference style)
// ---------------------------------------------------------------------------

function SignalRing({ progress, color, arrow }: { progress: number; color: string; arrow: string }) {
  const R = 62;
  const C = 2 * Math.PI * R;
  const remaining = Math.max(0, Math.min(1, 1 - progress));
  return (
    <div className="relative h-40 w-40" role="img" aria-label="Signal direction aur candle countdown ring">
      <svg viewBox="0 0 160 160" className="h-full w-full">
        <circle cx={80} cy={80} r={R} fill="none" stroke="var(--border)" strokeWidth={9} />
        <circle
          cx={80}
          cy={80}
          r={R}
          fill="none"
          stroke={color}
          strokeWidth={9}
          strokeLinecap="round"
          strokeDasharray={`${C * remaining} ${C}`}
          transform="rotate(-90 80 80)"
        />
      </svg>
      <div className="absolute inset-0 flex items-center justify-center text-6xl font-bold" style={{ color }}>
        {arrow}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Small pieces
// ---------------------------------------------------------------------------

function RsiGauge({ rsi }: { rsi: number | null }) {
  if (rsi == null) return <span className="font-mono">—</span>;
  const pct = Math.max(0, Math.min(100, rsi));
  const col = rsi >= 70 ? "var(--sell)" : rsi <= 30 ? "var(--buy)" : "var(--text)";
  return (
    <div>
      <div className="font-mono text-lg font-semibold" style={{ color: col }}>
        {rsi.toFixed(0)}
        <span className="ml-2 text-xs font-normal text-[var(--dim)]">
          {rsi >= 70 ? "overbought" : rsi <= 30 ? "oversold" : rsi > 50 ? "buyers strong" : "sellers strong"}
        </span>
      </div>
      <div className="relative mt-1.5 h-2 rounded-full bg-[var(--border)]">
        <div className="absolute inset-y-0 left-[30%] w-px bg-[var(--bg)] opacity-70" />
        <div className="absolute inset-y-0 left-[70%] w-px bg-[var(--bg)] opacity-70" />
        <div
          className="absolute top-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-[var(--bg)]"
          style={{ left: `${pct}%`, background: col }}
        />
      </div>
      <div className="mt-1 flex justify-between text-[10px] text-[var(--dim)]">
        <span>30 oversold</span>
        <span>70 overbought</span>
      </div>
    </div>
  );
}

function StatBox({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-3.5">
      <div className="text-[11px] font-medium uppercase tracking-wider text-[var(--dim)]">{label}</div>
      <div className="mt-1.5">{children}</div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// AZAN TRADES logo (screenshot jaisa, SVG se dobara banaya gaya): green
// circle ke andar green candlesticks + red upward arrow, saath bold yellow
// "AZAN TRADES" text.
// ---------------------------------------------------------------------------

function Logo({ compact = false }: { compact?: boolean }) {
  return (
    <div className="flex items-center justify-center gap-3" role="img" aria-label="Azan Trades logo">
      <svg viewBox="0 0 64 64" className={compact ? "h-11 w-11 shrink-0" : "h-14 w-14 shrink-0"} aria-hidden="true">
        <circle cx="32" cy="32" r="29" fill="#06281a" stroke="#22c55e" strokeWidth="3" />
        {/* green candlesticks, upar jati hui */}
        <g stroke="#22c55e" strokeWidth="2.4">
          <line x1="18" y1="34" x2="18" y2="48" />
          <line x1="30" y1="27" x2="30" y2="43" />
          <line x1="42" y1="19" x2="42" y2="36" />
        </g>
        <g fill="#22c55e">
          <rect x="13.5" y="38" width="9" height="8" rx="1" />
          <rect x="25.5" y="31" width="9" height="9" rx="1" />
          <rect x="37.5" y="23" width="9" height="10" rx="1" />
        </g>
        {/* red upward arrow */}
        <polyline points="12,46 26,34 36,38 50,20" fill="none" stroke="#ef4444" strokeWidth="3.4" strokeLinecap="round" strokeLinejoin="round" />
        <polyline points="41,19 51,18 50,28" fill="none" stroke="#ef4444" strokeWidth="3.4" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <span
        className={`font-display font-bold tracking-wide ${compact ? "text-2xl" : "text-3xl"}`}
        style={{ color: "var(--gold-bright)" }}
      >
        AZAN TRADES
      </span>
    </div>
  );
}

// Device id: is browser/device ki pehchan. Member key pehli login par isi
// device se bandh jati hai (server-side) — doosra device wahi key use nahi
// kar sakta. Id localStorage mein rehti hai; key khud memory mein hi rehti
// hai, refresh par dobara likhni parti hai.
function getDeviceId(): string {
  try {
    const existing = window.localStorage.getItem("azan-trades-device-id");
    if (existing && existing.length >= 8) return existing;
    const fresh =
      typeof crypto !== "undefined" && "randomUUID" in crypto
        ? crypto.randomUUID()
        : `dev-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
    window.localStorage.setItem("azan-trades-device-id", fresh);
    return fresh;
  } catch {
    return `dev-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
  }
}

function fmtDateTime(iso: string | null): string {
  if (!iso) return "kabhi nahi";
  return new Date(iso).toLocaleString("en-GB", {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}


// ---------------------------------------------------------------------------
// Time helpers — binary times phone ki clock par (jaisa pehle tha), news
// hamesha Pakistan time par, saaf likha hua.
// ---------------------------------------------------------------------------

function fmtCountdown(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const mm = String(m).padStart(2, "0");
  const ss = String(sec).padStart(2, "0");
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

function humanDur(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} seconds`;
  const m = Math.floor(s / 60);
  if (m < 60) return s % 60 ? `${m} minute ${s % 60} seconds` : `${m} minute`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h} ghante ${m % 60} minute` : `${h} ghante`;
}

const PKT = "Asia/Karachi";
function fmtPKT(iso: string | null, withSeconds = false): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleTimeString("en-US", {
    timeZone: PKT,
    hour: "2-digit",
    minute: "2-digit",
    ...(withSeconds ? { second: "2-digit" as const } : {}),
  });
}
function fmtPKTDate(iso: string | null): string {
  if (!iso) return "";
  return new Date(iso).toLocaleDateString("en-GB", { timeZone: PKT, weekday: "short", day: "2-digit", month: "short" });
}
function pktDayKey(ms: number): string {
  return new Date(ms).toLocaleDateString("en-CA", { timeZone: PKT });
}

function dirWordFor(mode: SignalMode, d: Dir): string {
  return mode === "forex" ? d : d === "BUY" ? "CALL" : "PUT";
}
const upDownOf = (d: Dir) => (d === "BUY" ? "UP" : "DOWN");
const dirColorOf = (d: Dir) => (d === "BUY" ? "var(--buy)" : "var(--sell)");

// Confidence bar: % sirf tab jab server ne % diya ho. Sirf label aaya hai to
// bar label ke hisaab se bharti hai lekin koi banaya hua % nahi likha jata.
function confidenceWidth(pct: number | null, label: string | null): number {
  if (pct != null) return Math.max(4, Math.min(100, pct));
  const s = (label ?? "").toLowerCase();
  if (/mazboot|strong|high|zyada/.test(s)) return 85;
  if (/kamzor|weak|low|kam/.test(s)) return 30;
  if (/theek|medium|darmiyana/.test(s)) return 58;
  return 50;
}

function ConfidenceBar({ pct, label, weak = false }: { pct: number | null; label: string | null; weak?: boolean }) {
  const w = weak && pct == null ? Math.min(35, confidenceWidth(pct, label)) : confidenceWidth(pct, label);
  const color = weak || (pct != null && pct < 50) ? "var(--sell)" : pct != null && pct >= 65 ? "var(--buy)" : "var(--wait)";
  const shown = label ?? (weak ? "Kamzor" : pct != null ? (pct >= 65 ? "Mazboot" : pct >= 50 ? "Theek" : "Kamzor") : null);
  if (pct == null && !shown) return null;
  return (
    <div>
      <div className="flex items-baseline justify-between gap-2 text-xs">
        <span className="text-[var(--dim)]">Confidence</span>
        <span className="font-display font-bold" style={{ color }}>
          {shown}
          {pct != null && <span className="ml-1.5 font-mono">{pct}%</span>}
        </span>
      </div>
      <div className="mt-1 h-2 overflow-hidden rounded-full bg-[var(--border)]" role="img" aria-label={`Confidence ${shown ?? ""} ${pct != null ? `${pct}%` : ""}`}>
        <div className="h-full rounded-full" style={{ width: `${w}%`, background: color }} />
      </div>
    </div>
  );
}

function PairPriceLine({ data }: { data: SignalData }) {
  const dec = data.priceDecimals;
  const cur = data.kind === "crypto" ? "$" : "";
  return (
    <div className="mt-2 flex flex-wrap items-baseline gap-x-3 gap-y-1 text-sm text-[var(--dim)]">
      <span className="font-display text-base font-bold text-[var(--text)]">{pairLabel(data.symbol)}</span>
      {data.livePrice > 0 && (
        <span className="font-mono font-semibold text-[var(--text)]">
          {cur}
          {fmtPrice(data.livePrice, dec)}
        </span>
      )}
      {data.changePct !== 0 && (
        <span className="font-mono" style={{ color: data.changePct >= 0 ? "var(--buy)" : "var(--sell)" }}>
          {data.changePct >= 0 ? "▲" : "▼"} {Math.abs(data.changePct).toFixed(2)}%
        </span>
      )}
      <span className="flex items-center gap-1.5 text-xs">
        <span className="signal-dot inline-block h-2 w-2 rounded-full" style={{ background: data.stale ? "var(--wait)" : "var(--buy)" }} />
        {data.stale ? "PURANA DATA" : "LIVE"} · {data.source}
      </span>
    </div>
  );
}

// Strategies jo waqai mili hain — naam ke saath, taake "setup + ML" sirf
// ek number na rahe. Koi fake confidence % yahan nahi banta.
function StrategiesAgreed({ data, muted = false, compact = false }: { data: SignalData; muted?: boolean; compact?: boolean }) {
  const list = data.signal.strategies;
  const n = data.signal.score ?? (data.signal.strategyCount || list.length);
  if (n === 0 && list.length === 0) return null;
  // ML signals par exhaustion score akela kuch nahi batata (mean-reversion
  // setup ka score 1 bhi ho sakta hai), is liye bar aur label model ke tier
  // se bante hain. Koi % nahi — model ka score win probability nahi hai.
  const isMl = data.signal.decisionSource === "ml";
  const barPct = isMl
    ? data.signal.strength === "mazboot" ? 100 : data.signal.strength === "medium" ? 66 : 33
    : (Math.min(n, 3) / 3) * 100;
  const strength = data.signal.strength;
  const sColor = muted ? "var(--wait)" : strength === "mazboot" ? "var(--accent)" : strength === "medium" ? "var(--wait)" : "var(--sell)";
  return (
    <div className="w-full text-left">
      <div className="flex flex-wrap items-baseline justify-between gap-x-2 text-sm">
        <span className="text-[var(--dim)]">Setup</span>
        <span className="font-display font-bold" style={{ color: sColor }}>
          {strengthWord(strength)}
          <span className="ml-2 font-mono text-xs font-medium text-[var(--dim)]">
            {isMl ? "setup + ML filter" : data.signal.score != null ? `score ${data.signal.score}` : `${n} ${n === 1 ? "strategy" : "strategies"}`}
            {data.signal.htfTotal > 0 && ` · bare timeframe ${data.signal.htfAgree}/${data.signal.htfTotal} agree`}
          </span>
        </span>
      </div>
      <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-[var(--border)]">
        <div className="h-full rounded-full" style={{ width: `${barPct}%`, background: sColor }} />
      </div>
      {!compact && list.length > 0 && (
        <ul className="mt-2.5 flex flex-wrap gap-1.5" aria-label="Strategies jo agree hui">
          {list.map((s) => (
            <li
              key={s}
              className="rounded-full border border-[var(--border)] bg-[var(--surface-2)] px-2.5 py-1 text-xs font-medium"
            >
              <span style={{ color: sColor }}>✓</span> {s}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function BacktestLine({ data, mode }: { data: SignalData; mode: SignalMode }) {
  const b = data.backtest;
  if (b.total === 0 && b.winPct == null) return null;
  return (
    <div className="text-sm leading-relaxed text-[var(--dim)]">
      Backtest Win{" "}
      <span className="font-mono text-base font-bold" style={{ color: winPctColor(b.winPct) }}>
        {b.winPct != null ? `${b.winPct}%` : "—"}
      </span>{" "}
      <span className="font-mono text-xs">
        ({b.wins} WIN / {b.losses} LOSS · kul {b.total} {mode === "forex" ? "trades" : "signals"})
      </span>
      {b.total > 0 && b.total < 20 && (
        <span className="block text-xs" style={{ color: "var(--wait)" }}>
          Sirf {b.total} purane {mode === "forex" ? "trades" : "signals"} par based hai — chhota sample, is % par zyada bharosa na karo.
        </span>
      )}
      {b.winPct != null && b.winPct < 55 && mode === "binary" && (
        <span className="block text-xs" style={{ color: "var(--wait)" }}>
          ⚠ Is pair/timeframe ka backtest 55% se kam hai — chhupaya nahi gaya, risk samajh kar faisla karo.
        </span>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Binary states — har state alag rang mein, aur har card par sirf pair,
// direction, waqt, confidence. Wajah aur strategies "Aur tafseel" ke andar.
// ---------------------------------------------------------------------------

function CardTitle({ n, color, children }: { n: number; color: string; children: React.ReactNode }) {
  void n;
  return (
    <h2 className="font-display flex items-center gap-2 text-lg font-bold" style={{ color: "var(--gold-bright)" }}>
      <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: color }} aria-hidden="true" />
      <span className="min-w-0">{children}</span>
    </h2>
  );
}

function Tafseel({ children, label = "Aur tafseel" }: { children: React.ReactNode; label?: string }) {
  return (
    <details className="mt-3 rounded-xl border border-[var(--border)]">
      <summary className="cursor-pointer px-3 py-2.5 text-sm font-bold" style={{ color: "var(--gold-bright)" }}>
        {label}
      </summary>
      <div className="space-y-3 border-t border-[var(--border)] p-3 text-sm leading-relaxed">{children}</div>
    </details>
  );
}


// ---------------------------------------------------------------------------
// Darja. Ye sajawat nahi hai — KAMZOR ka sarmayi rang, us ka lafz aur entry
// countdown ka na hona hi wo hifazat hai jis ke baghair direction hamesha
// dena member ko pehle se zyada nuqsan karay ga. Koi "confidence 78%" yahan
// nahi banta: model ka score jeet ka imkaan nahi hai, aur 0.58 score ne
// forex par 52% diya tha. Screen par darja aur us darjay ka naapa hua
// Win% jata hai, sample ke saath.
// ---------------------------------------------------------------------------

const TIER_META: Record<Tier, { word: string; dots: string; color: string }> = {
  mazboot: { word: "MAZBOOT", dots: "●●●", color: "var(--gold-bright)" },
  theek: { word: "THEEK", dots: "●●○", color: "var(--wait)" },
  kamzor: { word: "KAMZOR", dots: "●○○", color: "var(--dim)" },
};

/** KAMZOR par direction sarmayi hai — hara/laal khud ek sifarish hota hai. */
function TierBadge({ tier, big = false }: { tier: Tier; big?: boolean }) {
  const m = TIER_META[tier];
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 font-mono font-bold uppercase tracking-wide ${big ? "text-sm" : "text-[11px]"}`}
      style={{ borderColor: m.color, color: m.color }}
    >
      <span aria-hidden="true" className="tracking-[0.12em]">{m.dots}</span>
      {m.word}
    </span>
  );
}

function TierLine({ tier, stats, interval }: { tier: Tier | null; stats: TierStats | null; interval: string }) {
  if (!tier || !stats) return null;
  const m = TIER_META[tier];
  return (
    <div className="text-center">
      <p className="text-sm leading-relaxed text-[var(--dim)]">
        Test mein {interval} ke aise setup{" "}
        <strong className="tnum font-mono text-base" style={{ color: m.color }}>
          {stats.winPct.toFixed(1)}%
        </strong>{" "}
        jeetay <span className="tnum font-mono text-xs">({stats.n.toLocaleString("en-US")} trades)</span>
      </p>
      {tier === "theek" && stats.winPct < 54.1 && (
        <p className="mt-1 text-xs leading-relaxed" style={{ color: "var(--wait)" }}>
          85% payout par ye darja bhi breakeven (54.1%) se neeche tha — payout dekh kar lo, size chhota rakho.
        </p>
      )}
      {tier === "mazboot" && (
        <p className="mt-1 text-xs text-[var(--dim)]">
          Mazboot sirf crypto par banta hai, kyunke test mein forex wahan tak gaya hi nahi.
        </p>
      )}
    </div>
  );
}

type BetterPair = { loading: boolean; best: ScanRow | null; checked: boolean } | null;

/**
 * "Is waqt behtar mauqa kahan hai" — KAMZOR aur rukawat ke neeche.
 * Aadhe weekday scans mein sab se behtar mauqa bhi KAMZOR hota hai, to jab
 * kuch na ho to ye line wohi kehti hai. Ranking khud jhoot nahi banani
 * chahiye: pehle number par hona koi sifarish nahi hai.
 */
function BetterPairLine({
  better, interval, onOpen,
}: {
  better: BetterPair; interval: string; onOpen: (row: ScanRow) => void;
}) {
  if (!better) return null;
  if (better.loading)
    return <p className="mt-3 text-center text-sm text-[var(--dim)]">Baaki pairs dekhe ja rahe hain…</p>;
  if (!better.checked) return null;
  const b = better.best;
  if (!b || !b.tier || b.tier === "kamzor" || !b.direction)
    return (
      <p className="mt-3 rounded-xl bg-[var(--surface-2)] px-3 py-3 text-center text-sm font-semibold leading-relaxed">
        Is waqt {interval} par kisi pair par THEEK setup nahi hai.
        {b && b.direction ? (
          <span className="block text-xs font-medium text-[var(--dim)]">
            Sab se qareeb {pairLabel(b.symbol)} hai, lekin wo bhi KAMZOR hai — thori dair baad dekho.
          </span>
        ) : (
          <span className="block text-xs font-medium text-[var(--dim)]">Thori dair baad dobara dekho.</span>
        )}
      </p>
    );
  return (
    <button
      onClick={() => onOpen(b)}
      className="mt-3 w-full rounded-xl border-2 px-3 py-3 text-center"
      style={{ borderColor: "var(--gold)", background: "var(--surface-2)" }}
    >
      <span className="block text-[11px] font-bold uppercase tracking-[0.14em] text-[var(--dim)]">
        Is waqt behtar mauqa
      </span>
      <span className="mt-1 flex flex-wrap items-center justify-center gap-2">
        <span className="font-display text-lg font-bold">{pairLabel(b.symbol)}</span>
        <span className="font-display text-lg font-bold" style={{ color: dirColorOf(b.direction) }}>
          {dirWordFor("binary", b.direction)} {b.direction === "BUY" ? "↑" : "↓"}
        </span>
        <TierBadge tier={b.tier} />
      </span>
      {b.tierStats && (
        <span className="tnum mt-0.5 block font-mono text-xs text-[var(--dim)]">
          test mein {b.tierStats.winPct.toFixed(1)}% · isay kholo
        </span>
      )}
    </button>
  );
}

/** KAMZOR — direction hai, trade nahi hai. Koi hara rang, koi countdown. */
function KamzorCard({
  data, better, onOpen, was,
}: {
  data: SignalData; better: BetterPair; onOpen: (row: ScanRow) => void;
  was?: { tier: Tier | null; direction: Dir | null } | null;
}) {
  const d = data.preAlert?.direction ?? data.signal.direction;
  if (!d) return null;
  const grey = "#8a94a6";
  const confirmed = data.status === "confirmed";
  const nextMs = msOf(data.confirmAt ?? data.entryAt);
  const changed = was?.tier && was.tier !== "kamzor";
  return (
    <section aria-label="Kamzor direction" className="mt-3 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-display text-xl font-bold">{pairLabel(data.symbol)}</span>
        <span className="font-mono text-[11px] uppercase tracking-wide text-[var(--dim)]">
          Binary {data.interval}{confirmed ? " · candle band ho gayi" : " · candle chal rahi hai"}
        </span>
      </div>
      <div className="mt-3 text-center">
        <div className="font-display text-4xl font-bold leading-none" style={{ color: grey }}>TRADE NAHI</div>
        <div className="mt-1.5 text-lg font-semibold" style={{ color: grey }}>
          Andaza sirf {dirWordFor("binary", d)} {d === "BUY" ? "↑" : "↓"} hai
        </div>
        <div className="mt-2.5 flex justify-center"><TierBadge tier="kamzor" big /></div>
        <p className="mx-auto mt-3 max-w-md rounded-xl border border-[var(--border)] bg-[var(--surface-2)] px-3 py-3 text-base font-bold leading-relaxed">
          {changed
            ? `${TIER_META[was.tier as Tier].word} tha, candle beech mein band hui — ab KAMZOR hai. Ye trade chhor do.`
            : "KAMZOR — is par trade mat lo."}
          {data.tierStats && (
            <span className="mt-1 block text-sm font-medium text-[var(--dim)]">
              Test mein ye {data.tierStats.winPct.toFixed(1)}% tha ({data.tierStats.n.toLocaleString("en-US")} candles),
              yani payout ke baad nuqsan hai.
            </span>
          )}
        </p>
        {!confirmed && <EntryCandleLine entryMs={nextMs} intervalSec={data.intervalSec} now={Date.now()} />}
        {!confirmed && <MtgLine mtg={data.mtg} />}
        {!confirmed && Number.isFinite(nextMs) && (
          <p className="mt-2.5 text-sm text-[var(--dim)]">
            Agli candle <span className="tnum font-mono font-semibold text-[var(--text)]">{fmtClock(new Date(nextMs).toISOString())}</span> par.
            Setup aksar candle ke aakhri hisse mein banta hai, to wahin dobara GENERATE karo.
          </p>
        )}
      </div>
      <BetterPairLine better={better} interval={data.interval} onOpen={onOpen} />
      <Tafseel>
        {data.signal.checks.map((c) => (
          <p key={c.label} className="text-[var(--dim)]">· {c.label}</p>
        ))}
        {data.warnings.map((w) => <p key={w} className="text-xs" style={{ color: "var(--wait)" }}>⚠ {w}</p>)}
        {data.tierStats?.scope && <p className="text-xs text-[var(--dim)]">Darjay ka naap: {data.tierStats.scope}.</p>}
        <BacktestLine data={data} mode="binary" />
      </Tafseel>
    </section>
  );
}

function PreAlertCard({
  data, now, phase, error, onManualConfirm,
}: {
  data: SignalData; now: number;
  phase: "waiting" | "checking" | "failed" | "stale_feed";
  error: string | null; onManualConfirm: () => void;
}) {
  const a = data.preAlert;
  const d = a?.direction ?? null;
  const confirmMs = msOf(a?.confirmAt ?? data.confirmAt);
  const entryMs = msOf(a?.entryAt ?? data.entryAt);
  const prep = a?.prepSeconds ?? data.prepSeconds;
  return (
    <section aria-label="Tayyar raho" className="prealert-card mt-3 overflow-hidden rounded-[var(--radius)] border-2 bg-[var(--surface)]" style={{ borderColor: "var(--wait)" }}>
      <div className="p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-display text-xl font-bold">{pairLabel(data.symbol)}</span>
          <span className="rounded-full px-2.5 py-1 font-mono text-[11px] font-bold uppercase tracking-wide" style={{ background: "rgba(245,158,11,0.16)", color: "var(--wait)" }}>
            ⏳ Pre-alert · {data.interval}
          </span>
        </div>
        <div className="mt-3 text-center">
          <div className="font-display text-4xl font-bold tracking-wide" style={{ color: "var(--wait)" }}>TAYYAR RAHO</div>
          <div className="font-display mt-1 text-2xl font-bold" style={{ color: "var(--sell)" }}>ABHI TRADE NAHI</div>
          {d && (
            <div className="mt-1 text-lg font-semibold text-[var(--dim)]">
              Candle band honay par shayad {dirWordFor("binary", d)} ({upDownOf(d)}) {d === "BUY" ? "↑" : "↓"} bane — abhi ye final nahi hai
            </div>
          )}
          {data.tier && <div className="mt-2.5 flex justify-center"><TierBadge tier={data.tier} big /></div>}
          <div className="mt-2"><TierLine tier={data.tier} stats={data.tierStats} interval={data.interval} /></div>
          <div className="tnum mt-3 font-mono text-5xl font-bold leading-none" role="timer">
            {Number.isFinite(confirmMs) ? fmtCountdown(confirmMs - now) : "—"}
          </div>
          <p className="mt-1.5 font-mono text-xs text-[var(--dim)]">
            confirmation{Number.isFinite(confirmMs) ? ` · ${fmtClock(new Date(confirmMs).toISOString())}` : ""}
            {Number.isFinite(entryMs) ? ` · entry candle ${fmtClock(new Date(entryMs).toISOString())}` : ""} · expiry {expiryLabel(data.interval)}
          </p>
          <EntryCandleLine entryMs={entryMs} intervalSec={data.intervalSec} now={now} />
          <MtgLine mtg={data.mtg} />
          <p className="mt-3 rounded-xl border px-3 py-2.5 text-base font-bold" style={{ borderColor: "var(--wait)", color: "var(--wait)" }}>
            Confirm honay tak trade MAT lagao
          </p>
          {data.intervalSec >= 900 && Number.isFinite(confirmMs) ? (
            <p className="mx-auto mt-2 max-w-md text-sm leading-relaxed text-[var(--dim)]">
              Ye {data.interval} ki candle hai aur abhi chal rahi hai. Confirmation{" "}
              <strong className="tnum font-mono text-[var(--text)]">{fmtClock(new Date(confirmMs).toISOString())}</strong>{" "}
              par aayegi, candle band honay par — itni dair mein candle kahin bhi band ho sakti hai, aur darja
              badal bhi sakta hai. Screen khuli rakho, trade abhi mat lagao.
            </p>
          ) : prep != null && prep > 0 ? (
            <p className="mt-2 text-xs text-[var(--dim)]">Broker par pair aur expiry abhi set kar lo — confirmation entry ke saath hi aayegi.</p>
          ) : null}
        </div>
        {phase === "checking" && (
          <p className="mt-3 rounded-xl bg-[var(--surface-2)] px-3 py-3 text-center font-display font-bold" style={{ color: "var(--wait)" }} role="status">
            Confirm check ho raha hai…
          </p>
        )}
        {(phase === "failed" || phase === "stale_feed") && (
          <div className="mt-3 rounded-xl border px-3 py-3 text-center" style={{ borderColor: "var(--wait)" }} role="alert">
            <p className="text-sm font-medium">{phase === "stale_feed" ? "Band candle feed mein abhi nahi aayi." : (error ?? "Confirm check nahi ho saka.")}</p>
            <button onClick={onManualConfirm} className="font-display mt-2 rounded-xl bg-[var(--accent)] px-5 py-3 font-bold text-[var(--on-accent)]">AB CONFIRM CHECK KARO</button>
          </div>
        )}
        {(a?.confirmIf || a?.cancelIf || a?.reason || data.signal.strategies.length > 0) && (
          <Tafseel>
            {a?.confirmIf && <p><strong style={{ color: "var(--buy)" }}>Confirm kab hoga: </strong>{a.confirmIf}</p>}
            {a?.cancelIf && <p><strong style={{ color: "var(--sell)" }}>Cancel kab hoga: </strong>{a.cancelIf}</p>}
            {a?.reason && <p className="text-[var(--dim)]">{a.reason}</p>}
            {data.warnings.map((w) => <p key={w} className="text-xs" style={{ color: "var(--wait)" }}>⚠ {w}</p>)}
            {data.tierStats?.scope && <p className="text-xs text-[var(--dim)]">Darjay ka naap: {data.tierStats.scope}.</p>}
            <StrategiesAgreed data={data} muted />
          </Tafseel>
        )}
      </div>
    </section>
  );
}

function CancelledCard({ data, note, mode }: { data: SignalData; note: string | null; mode: SignalMode }) {
  void mode;
  return (
    <section aria-label="Signal cancel" className="mt-3 rounded-[var(--radius)] border-2 bg-[var(--surface)] p-4" style={{ borderColor: "#3d4656" }}>
      <span className="font-display text-xl font-bold">{pairLabel(data.symbol)}</span>
      <div className="mt-4 text-center">
        <div className="text-4xl" aria-hidden="true">🛡️</div>
        <div className="font-display mt-1 text-3xl font-bold">
          {data.reasonCode === "news_blackout" ? "NEWS AA GAYI" : data.reasonCode === "session_excluded" ? "ROLLOVER" : "TRADE RUK GAYI"}
        </div>
        <p className="mt-1.5 text-base font-medium">Beech mein rukawat aa gayi — <span style={{ color: "var(--buy)" }}>paisa bacha.</span></p>
        {(note ?? data.reason) && <p className="mx-auto mt-2 max-w-md text-sm leading-relaxed text-[var(--dim)]">{note ?? data.reason}</p>}
        <p className="mt-3 text-sm text-[var(--dim)]">
          {data.retryHint ?? "Agli candle par dobara GENERATE SIGNAL dabao."}
          {data.retryAt && <span className="tnum font-mono"> ({fmtClock(data.retryAt)})</span>}
        </p>
      </div>
    </section>
  );
}

function NoTradeCard({
  data, mode, now, better, onOpen,
}: {
  data: SignalData; mode: SignalMode; now: number;
  better?: BetterPair; onOpen?: (row: ScanRow) => void;
}) {
  const boundary = Math.ceil((now + 1) / (data.intervalSec * 1000)) * data.intervalSec * 1000;
  const retry = data.retryAt ?? (data.stale ? null : new Date(boundary).toISOString());
  // NO TRADE sirf do jagah bacha hai: market band, ya data nahi aaya. Baqi
  // sab ka apna naam hai, kyunke "market saaf nahi hai" member ko kuch
  // nahi batata aur bot ko toota hua dikhata hai.
  const title =
    data.reasonCode === "market_closed" || data.stale ? "NO TRADE"
    : data.reasonCode === "session_excluded" ? "ROLLOVER"
    : data.reasonCode === "data_unreliable" ? "IS PAIR PAR NAHI"
    : data.reasonCode === "low_volatility" ? "VOLATILITY KAM HAI"
    : mode === "forex" ? "ABHI PLAN NAHI BANA"
    : "NO TRADE";
  const sub =
    data.reasonCode === "market_closed" || data.stale ? "Market band hai"
    : data.reasonCode === "session_excluded" ? "Is waqt forex ka signal nahi banta"
    : data.reasonCode === "data_unreliable" ? "Feed is pair par bharosay ke qabil nahi"
    : mode === "forex" ? "Is candle par saaf setup nahi hai"
    : "Data nahi aaya";
  return (
    <section aria-label={title} className="mt-3 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-display text-xl font-bold">{pairLabel(data.symbol)}</span>
        <span className="font-mono text-[11px] uppercase tracking-wide text-[var(--dim)]">{mode === "forex" ? `Forex ${data.interval}` : `Binary ${data.interval}`}</span>
      </div>
      <div className="mt-4 text-center">
        <div className="font-display text-3xl font-bold leading-tight text-[var(--dim)]">{title}</div>
        <p className="mt-1 text-base font-semibold">{sub}</p>
        {data.reason && <p className="mx-auto mt-2 max-w-md text-sm leading-relaxed text-[var(--dim)]">{data.reason}</p>}
        <p className="mt-3 text-sm">
          {data.retryHint ?? (data.stale ? "Market khulne par dobara dekho — crypto 24/7 khula hai." : "Agli candle band honay par dobara dekho.")}
          {retry && !data.stale && (
            <span className="tnum ml-1 font-mono font-bold" style={{ color: "var(--gold-bright)" }}>
              {fmtClock(retry)} · {fmtCountdown(msOf(retry) - now)}
            </span>
          )}
        </p>
      </div>
      {mode === "binary" && onOpen && (
        <BetterPairLine better={better ?? null} interval={data.interval} onOpen={onOpen} />
      )}
      {mode === "forex" && data.backtest.note && (
        <Tafseel><p className="text-xs leading-relaxed text-[var(--dim)]">{data.backtest.note}</p></Tafseel>
      )}
    </section>
  );
}

function NewsBlackoutCard({
  data, mode, now, better, onOpen,
}: {
  data: SignalData; mode: SignalMode; now: number;
  better?: BetterPair; onOpen?: (row: ScanRow) => void;
}) {
  const n = data.news;
  const safeMs = msOf(n?.safeAt ?? data.retryAt);
  return (
    <section aria-label="News blackout" className="mt-3 overflow-hidden rounded-[var(--radius)] border-2 bg-[var(--surface)]" style={{ borderColor: "var(--sell)" }}>
      <div className="blackout-stripes h-2" aria-hidden="true" />
      <div className="p-4">
        <span className="font-display text-xl font-bold">{pairLabel(data.symbol)}</span>
        <div className="mt-3 text-center">
          <div className="font-display text-3xl font-bold leading-tight" style={{ color: "var(--sell)" }}>📰 NEWS — TRADE MAT LO</div>
          {n?.event && (
            <p className="mt-2 text-base font-semibold">
              {n.currency && <span className="mr-2 rounded-md bg-[var(--sell)] px-2 py-0.5 font-mono text-xs font-bold text-white">{n.currency}</span>}
              {n.event}{n.time ? <span className="tnum ml-2 font-mono text-sm text-[var(--dim)]">{fmtPKT(n.time)} PKT</span> : null}
            </p>
          )}
          {Number.isFinite(safeMs) && (
            <p className="mt-3 text-sm">
              Safe <strong className="tnum font-mono" style={{ color: "var(--buy)" }}>{fmtPKT(new Date(safeMs).toISOString())} PKT</strong> ke baad
              {safeMs > now && <span className="tnum ml-1 font-mono text-[var(--dim)]">({fmtCountdown(safeMs - now)})</span>}
            </p>
          )}
          <p className="mt-2 text-sm text-[var(--dim)]">News par trade leni hai to NEWS panel se lo.</p>
        </div>
        {mode === "binary" && onOpen && <BetterPairLine better={better ?? null} interval={data.interval} onOpen={onOpen} />}
        {data.reason && <Tafseel><p className="text-[var(--dim)]">{data.reason}</p></Tafseel>}
      </div>
    </section>
  );
}

// CONFIRMED binary — pair, BARA CALL/PUT, entry countdown, confidence. Bas.
function BinaryConfirmed({
  data, now, wasPreAlert, was,
}: {
  data: SignalData; now: number; wasPreAlert: boolean;
  was?: { tier: Tier | null; direction: Dir | null } | null;
}) {
  const d = data.signal.direction;
  if (!d) return null;
  // Candle ulti taraf band hui to tayyari dusri taraf ki thi. Direction
  // chhupana bhi ghalat hai aur bhagte hue ulti trade lagwana bhi, to card
  // amber ho jata hai aur "LAGAO" nahi kehta.
  const flipped = was?.direction != null && was.direction !== d;
  const color = flipped ? "var(--wait)" : dirColorOf(d);
  const word = dirWordFor("binary", d);
  const entryMs = msOf(data.entryAt);
  const closeMs = msOf(data.nextCandleAt);
  const beforeEntry = Number.isFinite(entryMs) && now < entryMs;
  const inCandle = Number.isFinite(entryMs) && Number.isFinite(closeMs) && now >= entryMs && now < closeMs;
  const passed = Number.isFinite(closeMs) && now >= closeMs;
  const prepMs = (data.prepSeconds ?? 0) * 1000;
  const ringProgress = passed ? 1
    : inCandle ? Math.max(0, Math.min(1, (now - entryMs) / Math.max(1, closeMs - entryMs)))
    : beforeEntry && prepMs > 0 ? Math.max(0, Math.min(1, 1 - (entryMs - now) / prepMs)) : 0;
  const late = inCandle && closeMs - now < Math.min(20000, data.intervalSec * 250);
  const tooLate = data.stillTradeable === false;

  return (
    <section aria-label="Confirmed binary signal" className="mt-3 overflow-hidden rounded-[var(--radius)] border-2 bg-[var(--surface)]" style={{ borderColor: color }}>
      <div className="p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-display text-xl font-bold">{pairLabel(data.symbol)}</span>
          <span className="rounded-full px-2.5 py-1 font-mono text-[11px] font-bold uppercase tracking-wide text-white" style={{ background: color }}>
            ✓ Confirmed{wasPreAlert ? " · candle band ho gayi" : ""}
          </span>
        </div>
        <div className="mt-2 flex flex-col items-center text-center">
          <SignalRing progress={ringProgress} color={color} arrow={d === "BUY" ? "↑" : "↓"} />
          <div className="font-display mt-1 text-6xl font-bold leading-none" style={{ color }}>{word}</div>
          <div className="mt-2 rounded-full px-3 py-1 text-sm font-bold uppercase tracking-wide text-white" style={{ background: color }}>
            {upDownOf(d)} {d === "BUY" ? "↑" : "↓"} · Expiry {expiryLabel(data.interval)}
          </div>
          {data.tier && <div className="mt-2.5"><TierBadge tier={data.tier} big /></div>}
        </div>
        <div className="mt-2"><TierLine tier={data.tier} stats={data.tierStats} interval={data.interval} /></div>
        {was?.tier && data.tier && was.tier !== data.tier && !flipped && (
          <p className="mt-2 text-center text-sm font-semibold" style={{ color: "var(--wait)" }}>
            Candle band honay par darja {TIER_META[was.tier].word} se {TIER_META[data.tier].word} ho gaya.
          </p>
        )}
        {flipped && (
          <p className="mx-auto mt-3 max-w-md rounded-xl border px-3 py-3 text-center text-sm font-bold leading-relaxed" style={{ borderColor: "var(--wait)", color: "var(--wait)" }}>
            Candle ulti taraf band hui hai — tumhari tayyari {was?.direction === "BUY" ? "CALL" : "PUT"} ki thi.
            Jaldi mein ulti trade mat lagao, ye trade chhorna behtar hai.
          </p>
        )}

        <EntryCandleLine entryMs={entryMs} intervalSec={data.intervalSec} now={now} />
        <MtgLine mtg={data.mtg} />
        {data.stale ? (
          <p className="mt-4 text-center text-sm font-semibold" style={{ color: "var(--wait)" }}>Market band hai — khulne par naya signal lo.</p>
        ) : Number.isFinite(entryMs) ? (
          <div className="mt-4 rounded-[var(--radius)] px-3 py-3.5 text-center" style={{ background: inCandle && !flipped && data.stillTradeable !== false ? color : "var(--surface-2)" }} role="status" aria-live="polite">
            {passed ? (
              <p className="font-display text-lg font-bold">Ye candle band ho gayi — naya signal lo.</p>
            ) : tooLate ? (
              <div>
                <p className="font-display text-xl font-bold" style={{ color: "var(--wait)" }}>DER HO GAYI — YE TRADE CHHOR DO</p>
                <p className="mt-1 text-sm text-[var(--dim)]">
                  Entry candle ka {data.lateBySeconds ?? ""} second guzar chuka tha jab confirmation aayi. Guzri entry ke peeche bhagna backtest mein nahi tha.
                </p>
              </div>
            ) : inCandle && flipped ? (
              <p className="font-display text-lg font-bold" style={{ color: "var(--wait)" }}>
                Entry candle khul chuki hai — lekin tayyari ulti thi, is liye chhor do.
              </p>
            ) : inCandle ? (
              <>
                <div className="font-display text-3xl font-bold text-white">LAGAO — ABHI</div>
                <p className="tnum mt-0.5 font-mono text-sm text-white/90">
                  candle {fmtClock(new Date(entryMs).toISOString())} · band honay mein {fmtCountdown(closeMs - now)}
                </p>
                <p className="mt-1 text-sm font-bold text-white">
                  Quotex expiry is candle ke band honay tak rakho ({fmtClock(new Date(closeMs).toISOString())}) — poori {expiryLabel(data.interval)} dobara mat lagao.
                </p>
                {late && <p className="mt-1 text-sm font-bold text-white">⚠ Candle khatam honay wali hai — reh gayi to chhor do.</p>}
              </>
            ) : (
              <>
                <div className="tnum font-mono text-4xl font-bold leading-none" style={{ color }} role="timer">{fmtCountdown(entryMs - now)}</div>
                <p className="tnum mt-1.5 font-mono text-xs text-[var(--dim)]">
                  entry candle {fmtClock(new Date(entryMs).toISOString())}
                  {Number.isFinite(closeMs) ? ` · band ${fmtClock(new Date(closeMs).toISOString())}` : ""} — tayyar raho
                </p>
              </>
            )}
          </div>
        ) : null}

        <Tafseel>
          <StrategiesAgreed data={data} />
          {data.warnings.map((w) => <p key={w} className="text-xs" style={{ color: "var(--wait)" }}>⚠ {w}</p>)}
          {data.tierStats?.scope && <p className="text-xs text-[var(--dim)]">Darjay ka naap: {data.tierStats.scope}.</p>}
          <BacktestLine data={data} mode="binary" />
          <p className="tnum font-mono text-xs text-[var(--dim)]">
            {data.signal.candleTime ? `signal candle ${fmtClock(data.signal.candleTime)} · ` : ""}
            {data.confirmAt ? `confirm ${fmtClock(data.confirmAt)} · ` : ""}
            {data.signal.entryPrice != null ? `price ${fmtPrice(data.signal.entryPrice, data.priceDecimals)} · ` : ""}
            {data.source}
          </p>
        </Tafseel>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// FOREX trade ticket. Ye binary se jaan boojh kar bilkul mukhtalif hai: koi
// ring nahi, koi candle countdown nahi, UP/DOWN ki zuban nahi. Ticket par
// entry, stop, dono targets, R:R, invalidation aur lot size — bas.
// ---------------------------------------------------------------------------

// Position size ke contract assumptions. Price ki doori se hisaab hota hai,
// pips se nahi, taake gold/crypto par pip ki definition ka farq lot kharab na
// kare. Cross pairs par conversion rate feed mein nahi aata, is liye wahan
// qareebi (approximate) rate lagti hai aur card par saaf likha jata hai.
function contractValuePerPriceUnit(symbol: string, price: number): { usdPerUnit: number; label: string; approx: boolean } | null {
  if (symbol === "XAU/USD") return { usdPerUnit: 100, label: "1.00 lot = 100 oz gold", approx: false };
  if (symbol === "XAG/USD") return { usdPerUnit: 5000, label: "1.00 lot = 5,000 oz silver", approx: false };
  if (/^BTC/.test(symbol)) return { usdPerUnit: 1, label: "1.00 lot = 1 BTC", approx: true };
  if (/^ETH/.test(symbol)) return { usdPerUnit: 1, label: "1.00 lot = 1 ETH", approx: true };
  if (/^SOL/.test(symbol)) return { usdPerUnit: 1, label: "1.00 lot = 1 SOL", approx: true };
  if (symbol === "DXY") return null; // index ka contract har broker ka alag hai
  const [base, quote] = symbol.split("/");
  if (!base || !quote) return null;
  if (quote === "USD") return { usdPerUnit: 100_000, label: "1.00 lot = 100,000 units", approx: false };
  if (base === "USD" && price > 0)
    return { usdPerUnit: 100_000 / price, label: "1.00 lot = 100,000 USD", approx: false };
  // Cross: quote currency ko USD mein badalne ki qareebi qeemat
  const toUsd: Record<string, number> = { GBP: 1.27, EUR: 1.08, AUD: 0.66, NZD: 0.61, CAD: 0.73, CHF: 1.13, JPY: 0.0065 };
  const f = toUsd[quote];
  return f ? { usdPerUnit: 100_000 * f, label: "1.00 lot = 100,000 units", approx: true } : null;
}

function PositionCalculator({ symbol, plan }: { symbol: string; plan: ForexPlan }) {
  const [account, setAccount] = useState<string>(() => {
    try {
      return window.localStorage.getItem("azan-forex-account") ?? "500";
    } catch {
      return "500";
    }
  });
  const [riskPct, setRiskPct] = useState<string>(() => {
    try {
      return window.localStorage.getItem("azan-forex-risk-pct") ?? "1";
    } catch {
      return "1";
    }
  });
  const remember = (k: string, v: string) => {
    try {
      window.localStorage.setItem(k, v);
    } catch {
      /* localStorage band ho to bhi calculator chalta rahe */
    }
  };
  const acc = Number(account);
  const rp = Number(riskPct);
  const valid = Number.isFinite(acc) && acc > 0 && Number.isFinite(rp) && rp > 0;
  const riskUsd = valid ? (acc * rp) / 100 : null;
  const contract = contractValuePerPriceUnit(symbol, plan.entry);
  const slDist = Math.abs(plan.entry - plan.stopLoss);
  const riskPerLot = contract && slDist > 0 ? contract.usdPerUnit * slDist : null;
  const rawLots = riskUsd != null && riskPerLot ? riskUsd / riskPerLot : null;
  // Hamesha NEECHE round — lot kabhi tay risk se zyada na ho jaye
  const lots = rawLots != null ? Math.floor(rawLots * 100) / 100 : null;
  const tooSmall = lots != null && lots < 0.01;
  const actualRisk = lots != null && riskPerLot ? (tooSmall ? 0.01 : lots) * riskPerLot : null;
  const lotWord =
    lots == null || tooSmall
      ? null
      : lots >= 1
        ? `${lots.toFixed(2)} standard lots`
        : lots >= 0.1
          ? `${Math.round(lots * 10)} mini lots ke barabar`
          : `${Math.round(lots * 100)} micro lots ke barabar`;
  const money = (n: number) => `$${n.toLocaleString("en-US", { maximumFractionDigits: n < 100 ? 2 : 0 })}`;

  return (
    <div className="mt-4 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-2)] p-3.5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="font-display text-base font-bold" style={{ color: "var(--gold-bright)" }}>
          Lot Size Calculator
        </h3>
        <span className="text-[11px] text-[var(--dim)]">SL hit ho to kitna nuqsan — pehle ye tay karo</span>
      </div>
      <div className="mt-3 grid grid-cols-2 gap-3">
        <label className="block">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--dim)]">Account size ($)</span>
          <input
            type="number"
            inputMode="decimal"
            min="1"
            value={account}
            onChange={(e) => {
              setAccount(e.target.value);
              remember("azan-forex-account", e.target.value);
            }}
            className="tnum mt-1 w-full rounded-xl border border-[var(--gold-dim)] bg-[var(--surface)] px-3 py-2.5 font-mono text-base font-semibold outline-none focus:border-[var(--gold)]"
          />
        </label>
        <label className="block">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--dim)]">Risk per trade (%)</span>
          <input
            type="number"
            inputMode="decimal"
            min="0.1"
            step="0.5"
            value={riskPct}
            onChange={(e) => {
              setRiskPct(e.target.value);
              remember("azan-forex-risk-pct", e.target.value);
            }}
            className="tnum mt-1 w-full rounded-xl border border-[var(--gold-dim)] bg-[var(--surface)] px-3 py-2.5 font-mono text-base font-semibold outline-none focus:border-[var(--gold)]"
          />
        </label>
      </div>
      {rp > 2 && (
        <p className="mt-2 text-xs font-medium" style={{ color: "var(--wait)" }}>
          ⚠ {rp}% zyada hai — 1–2% rakho.
        </p>
      )}
      {!valid ? (
        <p className="mt-3 text-sm text-[var(--dim)]">Account aur risk likho, lot size yahin nikal aayega.</p>
      ) : !contract ? (
        <p className="mt-3 text-sm leading-relaxed">
          Risk <strong className="font-mono">{riskUsd != null ? money(riskUsd) : "—"}</strong> — {pairLabel(symbol)} ka contract har broker ka alag hai, lot broker ki specification se rakho.
        </p>
      ) : (
        <>
          <div className="mt-3 grid grid-cols-2 gap-3 text-center">
            <div className="rounded-xl bg-[var(--surface)] px-2 py-3">
              <div className="text-[10px] font-semibold uppercase tracking-[0.14em] text-[var(--dim)]">Risk (SL hit ho to)</div>
              <div className="tnum font-mono text-2xl font-bold" style={{ color: "var(--sell)" }}>
                {actualRisk != null ? money(actualRisk) : "—"}
              </div>
              <div className="text-[11px] text-[var(--dim)]">
                tay risk {riskUsd != null ? money(riskUsd) : "—"} ({rp}%)
              </div>
            </div>
            <div className="rounded-xl bg-[var(--surface)] px-2 py-3">
              <div className="text-[10px] font-semibold uppercase tracking-[0.14em] text-[var(--dim)]">Lot size lagao</div>
              <div className="tnum font-mono text-2xl font-bold" style={{ color: "var(--gold-bright)" }}>
                {tooSmall ? "0.01 se kam" : lots != null ? lots.toFixed(2) : "—"}
              </div>
              <div className="text-[11px] text-[var(--dim)]">{lotWord ?? "sab se chhoti lot bhi bari hai"}</div>
            </div>
          </div>
          {tooSmall && (
            <p className="mt-2.5 text-sm font-medium leading-relaxed" style={{ color: "var(--wait)" }}>
              ⚠ 0.01 lot bhi tay risk se zyada hai — ye trade chhor do.
            </p>
          )}
          {plan.rr1 != null && actualRisk != null && !tooSmall && (
            <p className="mt-2.5 text-sm leading-relaxed text-[var(--dim)]">
              TP1 hit ho to taqreeban <strong className="font-mono" style={{ color: "var(--buy)" }}>{money(actualRisk * plan.rr1)}</strong>
              {plan.rr2 != null && (
                <>
                  {" "}aur TP2 tak jaye to <strong className="font-mono" style={{ color: "var(--buy)" }}>{money(actualRisk * plan.rr2)}</strong>
                </>
              )}{" "}
              — spread aur commission is mein shamil nahi hain.
            </p>
          )}
          <p className="mt-2 text-[11px] leading-relaxed text-[var(--dim)]">
            Hisaab {contract.label} par hai{contract.approx ? ", aur conversion rate qareebi (approximate) hai" : ""}.
            Broker ka contract size alag ho sakta hai, khaas tor par gold/crypto par.
          </p>
        </>
      )}
    </div>
  );
}

function TicketRow({
  label,
  sub,
  price,
  dec,
  color,
  right,
  strong = false,
}: {
  label: string;
  sub?: string | null;
  price: number;
  dec: number;
  color: string;
  right?: React.ReactNode;
  strong?: boolean;
}) {
  return (
    <div className="flex items-center gap-3 px-3.5 py-3">
      <span className="h-9 w-1.5 shrink-0 rounded-full" style={{ background: color }} aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <div className="text-[11px] font-bold uppercase tracking-[0.14em]" style={{ color }}>
          {label}
        </div>
        {sub && <div className="text-[11px] leading-snug text-[var(--dim)]">{sub}</div>}
      </div>
      <div className="shrink-0 text-right">
        <div className={`tnum font-mono font-bold ${strong ? "text-2xl" : "text-xl"}`} style={{ color }}>
          {fmtPrice(price, dec)}
        </div>
        {right && <div className="tnum font-mono text-[11px] text-[var(--dim)]">{right}</div>}
      </div>
    </div>
  );
}

function ForexTicket({ data, now }: { data: SignalData; now: number }) {
  const plan = data.forexPlan;
  const d = data.signal.direction ?? plan?.direction ?? null;
  if (!plan || !d) {
    return (
      <section aria-label="Forex plan nahi mila" className="mt-3 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4">
        <CardTitle n={2} color="#3d4656">Forex {data.interval} — Plan Nahi Mila</CardTitle>
        <PairPriceLine data={data} />
        <p className="mt-3 text-sm leading-relaxed">
          Is pair ka mukammal plan nahi aaya — dusra pair ya timeframe try karo.
        </p>
      </section>
    );
  }
  const color = dirColorOf(d);
  const dec = data.priceDecimals;
  const tf = plan.timeframe ?? data.interval;
  const drift = data.livePrice > 0 ? Math.abs(data.livePrice - plan.entry) : 0;
  const slDist = Math.abs(plan.entry - plan.stopLoss);
  const entryStale = slDist > 0 && drift > slDist * 0.35;
  const invalidation =
    plan.invalidation ??
    (plan.invalidationPrice != null
      ? `Trade invalid agar price ${fmtPrice(plan.invalidationPrice, dec)} ke ${d === "BUY" ? "neeche" : "upar"} band ho.`
      : `Trade invalid agar price stop loss ${fmtPrice(plan.stopLoss, dec)} ke ${d === "BUY" ? "neeche" : "upar"} band ho — wahan rukna nahi, nikalna hai.`);
  void now;

  return (
    <section aria-label="Step 2 — forex trade ticket" className="mt-3 scroll-mt-3 overflow-hidden rounded-[var(--radius)] border-2 bg-[var(--surface)]" style={{ borderColor: "var(--gold-dim)" }}>
      {/* Ticket ka upar wala hissa */}
      <div className="flex items-stretch">
        <div className="min-w-0 flex-1 p-4 pb-3">
          <div className="font-mono text-[10px] font-bold uppercase tracking-[0.22em] text-[var(--dim)]">
            Forex Trade Ticket · {tf} timeframe
          </div>
          <div className="font-display mt-1 text-2xl font-bold leading-tight">{pairLabel(data.symbol)}</div>
          <div className="tnum mt-0.5 font-mono text-sm text-[var(--dim)]">
            {data.livePrice > 0 && <>abhi price {fmtPrice(data.livePrice, dec)} · </>}
            {data.source}
            {data.stale ? " · purana data" : ""}
          </div>
        </div>
        <div className="flex shrink-0 flex-col items-center justify-center px-5 text-white" style={{ background: color }}>
          <span className="font-display text-3xl font-bold leading-none">{d}</span>
          <span className="mt-1 font-mono text-[10px] font-bold uppercase tracking-[0.18em] opacity-90">
            {d === "BUY" ? "▲ Long" : "▼ Short"}
          </span>
        </div>
      </div>

      <div className="px-4 pb-4">
        {entryStale && !data.stale && (
          <p className="mt-2 rounded-xl border px-3 py-2.5 text-sm font-medium leading-relaxed" style={{ borderColor: "var(--wait)", color: "var(--wait)" }}>
            ⚠ Price entry se door ja chuki hai — peeche na bhaago, naya signal lo.
          </p>
        )}

        <div className="mt-3 divide-y divide-[var(--border)] overflow-hidden rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-2)]">
          <TicketRow label="Entry" sub={data.signal.candleTime ? `${tf} band candle ${fmtClock(data.signal.candleTime)} par setup bana` : `${tf} setup`} price={plan.entry} dec={dec} color="var(--gold-bright)" strong />
          <TicketRow
            label="Stop Loss"
            sub={plan.slBasis}
            price={plan.stopLoss}
            dec={dec}
            color="var(--sell)"
            right={plan.slPips != null ? `${plan.slPips} pips door` : null}
          />
          {plan.tp1 != null && (
            <TicketRow
              label={plan.tp2 != null ? "TP1 — pehla target" : "Take Profit"}
              sub={plan.tp2 != null ? "yahan aadhi trade band karke SL entry par le aao" : plan.tpBasis}
              price={plan.tp1}
              dec={dec}
              color="var(--buy)"
              right={<>{plan.tp1Pips != null ? `${plan.tp1Pips} pips` : ""}{plan.rr1 != null ? ` · R:R 1:${plan.rr1}` : ""}</>}
            />
          )}
          {plan.tp2 != null && (
            <TicketRow
              label="TP2 — dusra target"
              sub={plan.tpBasis}
              price={plan.tp2}
              dec={dec}
              color="var(--buy)"
              right={<>{plan.tp2Pips != null ? `${plan.tp2Pips} pips` : ""}{plan.rr2 != null ? ` · R:R 1:${plan.rr2}` : ""}</>}
            />
          )}
        </div>

        {/* Risk : reward — ek nazar mein */}
        {plan.rr1 != null && (
          <div className="mt-3">
            <div className="flex items-baseline justify-between text-xs">
              <span className="font-semibold uppercase tracking-wider" style={{ color: "var(--sell)" }}>Risk 1</span>
              <span className="font-display text-sm font-bold" style={{ color: "var(--gold-bright)" }}>
                R:R 1:{plan.rr1}
                {plan.rr2 != null && <span className="text-[var(--dim)]"> → 1:{plan.rr2}</span>}
              </span>
              <span className="font-semibold uppercase tracking-wider" style={{ color: "var(--buy)" }}>
                Reward {plan.rr2 ?? plan.rr1}
              </span>
            </div>
            <div className="mt-1.5 flex h-2.5 overflow-hidden rounded-full" aria-hidden="true">
              <div style={{ width: `${(1 / (1 + (plan.rr2 ?? plan.rr1))) * 100}%`, background: "var(--sell)" }} />
              <div className="flex-1" style={{ background: "var(--buy)" }} />
            </div>
            {plan.rr1 < 1 && (
              <p className="mt-1 text-xs font-semibold" style={{ color: "var(--wait)" }}>
                ⚠ TP1 ka R:R 1 se kam hai — ye plan kamzor hai, chhorna behtar hai.
              </p>
            )}
          </div>
        )}

        <p className="mt-3 rounded-xl border px-3 py-2.5 text-sm leading-relaxed" style={{ borderColor: "var(--wait)", color: "var(--wait)" }}>
          Saaf baat: backtest mein ye plan {tf} par spread ke baad munafa nahi deta tha. Size chhota rakho aur SL
          hamesha lagao — number "Aur tafseel" mein hai.
        </p>
        <PositionCalculator symbol={data.symbol} plan={plan} />

        <Tafseel>
          {plan.reason && <p>{plan.reason}</p>}
          <p><span className="font-bold" style={{ color: "var(--sell)" }}>Invalidation: </span>{invalidation}</p>
          {data.warnings.map((w) => <p key={w} className="text-xs" style={{ color: "var(--wait)" }}>⚠ {w}</p>)}
          {data.backtest.note && <p className="text-xs leading-relaxed text-[var(--dim)]">{data.backtest.note}</p>}
        <ol className="mt-3 list-decimal space-y-1 pl-5 text-sm leading-relaxed text-[var(--dim)]">
          <li>Broker par {pairLabel(data.symbol)} kholo, lot size upar wala rakho.</li>
          <li>
            {d} entry lo aur <strong className="text-[var(--text)]">usi waqt</strong> SL {fmtPrice(plan.stopLoss, dec)}
            {plan.tp1 != null && <> aur TP {fmtPrice(plan.tp2 ?? plan.tp1, dec)}</>} laga do — SL ke baghair trade ek
            minute bhi na rakho.
          </li>
          {plan.tp2 != null && plan.tp1 != null && (
            <li>Price TP1 ({fmtPrice(plan.tp1, dec)}) par aaye to aadhi trade band karo aur SL entry par le aao, baqi TP2 ke liye chhor do.</li>
          )}
          <li>Ye {tf} ka plan hai, ghanton chal sakta hai. Bar bar dekh kar trade kharab na karo.</li>
        </ol>
        </Tafseel>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// NEWS panel. Har high/medium card par do wazeh block: NEWS CANDLE (release
// wali, sab se zyada risk, confidence kam) aur AGLI CANDLE (pehli band honay
// ke baad, dono mein mazboot). Har block mein binary row aur forex row dono.
// News se pehle agli candle ka scenario dono taraf barabar dikhta hai — koi
// ek direction bara bara nahi, kyunke wo jhoot hoga.
// ---------------------------------------------------------------------------

const IMPACT_META: Record<Impact, { label: string; color: string; bg: string }> = {
  high: { label: "HIGH IMPACT", color: "#ffffff", bg: "var(--sell)" },
  medium: { label: "MEDIUM", color: "#141005", bg: "var(--wait)" },
  low: { label: "LOW", color: "var(--dim)", bg: "var(--surface-2)" },
};

function DirChip({ d, mode, small = false }: { d: Dir; mode: SignalMode; small?: boolean }) {
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1 rounded-md font-mono font-bold text-white ${small ? "px-1.5 py-0.5 text-[11px]" : "px-2 py-1 text-xs"}`}
      style={{ background: dirColorOf(d) }}
    >
      {mode === "binary" ? `${upDownOf(d)} ${d === "BUY" ? "↑" : "↓"}` : d}
    </span>
  );
}

function NewsBinaryRows({ rows, now, muted }: { rows: NewsBinarySignal[]; now: number; muted?: boolean }) {
  if (rows.length === 0) return null;
  return (
    <div>
      <div className="flex items-center gap-2">
        <span className="rounded bg-[var(--surface)] px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase tracking-[0.14em]" style={{ color: "var(--gold-bright)" }}>
          Binary
        </span>
        <span className="h-px flex-1 bg-[var(--border)]" aria-hidden="true" />
      </div>
      <ul className="mt-2 space-y-2">
        {rows.map((r) => {
          const entryMs = msOf(r.entryAt);
          return (
            <li key={r.pair} className={muted ? "opacity-80" : undefined}>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
                <span className="font-display min-w-0 text-base font-bold">{pairLabel(r.pair)}</span>
                {r.dir1m && (
                  <span className="flex items-center gap-1 text-[11px] text-[var(--dim)]">
                    1m <DirChip d={r.dir1m} mode="binary" small />
                  </span>
                )}
                {r.dir5m && (
                  <span className="flex items-center gap-1 text-[11px] text-[var(--dim)]">
                    5m <DirChip d={r.dir5m} mode="binary" small />
                  </span>
                )}
                {r.dir1m && r.dir5m && r.dir1m !== r.dir5m && (
                  <span className="text-[11px] font-semibold" style={{ color: "var(--wait)" }}>
                    1m aur 5m ikhtilaf par hain
                  </span>
                )}
              </div>
              {Number.isFinite(entryMs) && (
                <p className="tnum mt-0.5 font-mono text-xs text-[var(--dim)]">
                  entry candle {fmtPKT(r.entryAt, true)} PKT
                  {entryMs > now ? (
                    <span className="ml-2 font-bold" style={{ color: "var(--gold-bright)" }}>
                      {fmtCountdown(entryMs - now)} baad
                    </span>
                  ) : now - entryMs < 5 * 60_000 ? (
                    <span className="ml-2 font-bold" style={{ color: "var(--wait)" }}>candle chal rahi hai</span>
                  ) : (
                    <span className="ml-2">waqt guzar gaya</span>
                  )}
                </p>
              )}
            </li>
          );
        })}
      </ul>
      {rows.some((r) => r.note) && (
        <Tafseel label="Confidence ki wajah">
          {rows.filter((r) => r.note).map((r) => (
            <p key={r.pair} className="text-xs leading-relaxed text-[var(--dim)]"><strong className="text-[var(--text)]">{pairLabel(r.pair)}: </strong>{r.note}</p>
          ))}
        </Tafseel>
      )}
    </div>
  );
}

function NewsForexRows({ rows, muted }: { rows: NewsForexSignal[]; muted?: boolean }) {
  if (rows.length === 0) return null;
  return (
    <div>
      <div className="flex items-center gap-2">
        <span className="rounded bg-[var(--surface)] px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase tracking-[0.14em]" style={{ color: "var(--gold-bright)" }}>
          Forex
        </span>
        <span className="h-px flex-1 bg-[var(--border)]" aria-hidden="true" />
      </div>
      <ul className="mt-2 space-y-2.5">
        {rows.map(({ pair, plan, priceDecimals: dec }) => (
          <li key={pair} className={muted ? "opacity-80" : undefined}>
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-display text-base font-bold">{pairLabel(pair)}</span>
              {plan.direction && <DirChip d={plan.direction} mode="forex" small />}
              {plan.rr1 != null && (
                <span className="tnum font-mono text-xs text-[var(--dim)]">
                  R:R 1:{plan.rr1}
                  {plan.rr2 != null ? ` → 1:${plan.rr2}` : ""}
                </span>
              )}
            </div>
            <div className="tnum mt-1 grid grid-cols-2 gap-x-3 gap-y-1 font-mono text-[13px]">
              <span>
                <span className="text-[var(--dim)]">Entry </span>
                <strong>{fmtPrice(plan.entry, dec)}</strong>
              </span>
              <span>
                <span style={{ color: "var(--sell)" }}>SL </span>
                <strong style={{ color: "var(--sell)" }}>{fmtPrice(plan.stopLoss, dec)}</strong>
                {plan.slPips != null && <span className="text-[11px] text-[var(--dim)]"> {plan.slPips}p</span>}
              </span>
              {plan.tp1 != null && (
                <span>
                  <span style={{ color: "var(--buy)" }}>{plan.tp2 != null ? "TP1 " : "TP "}</span>
                  <strong style={{ color: "var(--buy)" }}>{fmtPrice(plan.tp1, dec)}</strong>
                  {plan.tp1Pips != null && <span className="text-[11px] text-[var(--dim)]"> {plan.tp1Pips}p</span>}
                </span>
              )}
              {plan.tp2 != null && (
                <span>
                  <span style={{ color: "var(--buy)" }}>TP2 </span>
                  <strong style={{ color: "var(--buy)" }}>{fmtPrice(plan.tp2, dec)}</strong>
                  {plan.tp2Pips != null && <span className="text-[11px] text-[var(--dim)]"> {plan.tp2Pips}p</span>}
                </span>
              )}
            </div>
            {plan.reason && <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">{plan.reason}</p>}
          </li>
        ))}
      </ul>
    </div>
  );
}

function CandleBlockShell({
  title,
  badge,
  tone,
  children,
}: {
  title: string;
  badge: string;
  tone: "risky" | "strong" | "neutral";
  children: React.ReactNode;
}) {
  const color = tone === "risky" ? "var(--sell)" : tone === "strong" ? "var(--buy)" : "var(--wait)";
  return (
    <div
      className="overflow-hidden rounded-[var(--radius)] border-2 bg-[var(--surface-2)]"
      style={{ borderColor: tone === "neutral" ? "var(--border)" : color }}
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 px-3 py-2" style={{ background: tone === "risky" ? "rgba(239,68,68,0.14)" : tone === "strong" ? "rgba(34,197,94,0.12)" : "rgba(245,158,11,0.10)" }}>
        <span className="font-display text-base font-bold tracking-wide">{title}</span>
        <span className="rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide" style={{ background: color, color: tone === "neutral" ? "#141005" : "#ffffff" }}>
          {badge}
        </span>
      </div>
      <div className="space-y-3 p-3">{children}</div>
    </div>
  );
}

function ScenarioView({ ev }: { ev: NewsEvent }) {
  const hasText = ev.scenarioHigher || ev.scenarioLower;
  const hasPairs = ev.pairScenarios.length > 0 || ev.scenarioTexts.length > 0;
  if (!hasText && !hasPairs) {
    return (
      <p className="text-sm leading-relaxed text-[var(--dim)]">
        Scenario abhi nahi aaya — is event ko chhorna behtar hai.
      </p>
    );
  }
  return (
    <div className="space-y-3">
      <p className="text-sm font-semibold">Dono taraf tayyar raho — koi ek direction pakki nahi.</p>
      {hasText && (
        <Tafseel label="Scenario ki tafseel">
        <div className="grid gap-2.5 sm:grid-cols-2">
          <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5">
            <div className="text-[11px] font-bold uppercase tracking-wider text-[var(--dim)]">↑ Agar actual zyada aaya</div>
            <p className="mt-1 text-sm leading-relaxed">{ev.scenarioHigher ?? "—"}</p>
          </div>
          <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5">
            <div className="text-[11px] font-bold uppercase tracking-wider text-[var(--dim)]">↓ Agar actual kam aaya</div>
            <p className="mt-1 text-sm leading-relaxed">{ev.scenarioLower ?? "—"}</p>
          </div>
        </div>
        </Tafseel>
      )}
      {hasPairs && (
        <ul className="space-y-2">
          {ev.pairScenarios.map((s) => (
            <li key={s.pair} className="rounded-xl bg-[var(--surface)] px-3 py-2.5">
              <div className="flex flex-wrap items-baseline gap-x-2">
                <span className="font-display text-base font-bold">{pairLabel(s.pair)}</span>
                {s.expectedMove && <span className="tnum font-mono text-[11px] text-[var(--dim)]">expected move {s.expectedMove}</span>}
              </div>
              <div className="mt-1.5 grid gap-1.5 text-xs sm:grid-cols-2">
                <span className="flex flex-wrap items-center gap-1.5 text-[var(--dim)]">
                  Zyada aaya to
                  {s.higher ? (
                    <>
                      <span>binary</span> <DirChip d={s.higher} mode="binary" small />
                      <span>forex</span> <DirChip d={s.higher} mode="forex" small />
                    </>
                  ) : (
                    <span className="text-[var(--text)]">{s.higherText ?? "—"}</span>
                  )}
                </span>
                <span className="flex flex-wrap items-center gap-1.5 text-[var(--dim)]">
                  Kam aaya to
                  {s.lower ? (
                    <>
                      <span>binary</span> <DirChip d={s.lower} mode="binary" small />
                      <span>forex</span> <DirChip d={s.lower} mode="forex" small />
                    </>
                  ) : (
                    <span className="text-[var(--text)]">{s.lowerText ?? "—"}</span>
                  )}
                </span>
              </div>
            </li>
          ))}
        </ul>
      )}
      {ev.scenarioTexts.length > 0 && ev.pairScenarios.length === 0 && (
        <>
          <ul className="space-y-1.5">
            {ev.scenarioTexts.map((x) => (
              <li key={x.pair} className="flex flex-wrap items-baseline gap-x-2 rounded-xl bg-[var(--surface)] px-3 py-2.5">
                <span className="font-display font-bold">{pairLabel(x.pair)}</span>
                {x.expectedMove && <span className="tnum font-mono text-[11px] text-[var(--dim)]">expected move {x.expectedMove}</span>}
              </li>
            ))}
          </ul>
          <Tafseel label="Scenario — zyada aaya to, kam aaya to">
            {ev.scenarioTexts.map((x) => (
              <p key={x.pair} className="text-xs leading-relaxed text-[var(--dim)]"><strong className="text-[var(--text)]">{pairLabel(x.pair)}: </strong>{x.text}</p>
            ))}
          </Tafseel>
        </>
      )}
      {ev.expectedMove && (
        <p className="text-sm">
          Expected move: <strong className="tnum font-mono">{ev.expectedMove}</strong>
        </p>
      )}
      <p className="text-xs font-medium" style={{ color: "var(--wait)" }}>
        Andaza hai, wada nahi — size chhota rakho.
      </p>
    </div>
  );
}

function NewsEventCard({ ev, now }: { ev: NewsEvent; now: number }) {
  const meta = IMPACT_META[ev.impact];
  const t = msOf(ev.time);
  const released = ev.releasedFlag ?? ev.actual != null;
  const noSurprise = released && ev.forecast != null && ev.actual === ev.forecast;
  const v = ev.verdict;
  const nextBlock: NewsCandleBlock | null =
    ev.nextCandle ??
    (v && (v.binary.length || v.forex.length)
      ? {
          binary: v.binary,
          forex: v.forex,
          confidence: v.confidence,
          confidenceLabel: v.confidenceLabel,
          note: v.text,
          slNote: null,
          candleAt: v.entryAt,
          weak: v.phase === "weak",
        }
      : null);
  const waiting = released && (v?.phase === "waiting_first_candle" || (!nextBlock && v?.phase !== "weak" && Number.isFinite(t) && now - t < 10 * 60_000));
  const weak = v?.phase === "weak" || (nextBlock?.weak ?? false) || noSurprise;
  const firstCloseMs = msOf(v?.firstCandleCloseAt) || (Number.isFinite(t) ? t + 60_000 : NaN);
  const inBlackout = blackoutWindow(ev, now) != null;

  return (
    <article
      aria-label={`${ev.title} news card`}
      className="overflow-hidden rounded-[var(--radius)] border bg-[var(--surface)]"
      style={{ borderColor: ev.impact === "high" ? "var(--sell)" : ev.impact === "medium" ? "var(--gold-dim)" : "var(--border)", borderWidth: ev.impact === "high" ? 2 : 1 }}
    >
      {inBlackout && <div className="blackout-stripes h-2" aria-hidden="true" />}
      <div className="p-3.5 sm:p-4">
        {/* Event header */}
        <div className="flex items-start gap-3">
          <div className="shrink-0 rounded-xl bg-[var(--surface-2)] px-2.5 py-2 text-center">
            <div className="tnum font-mono text-base font-bold leading-none">{fmtPKT(ev.time)}</div>
            <div className="mt-1 text-[10px] uppercase tracking-wide text-[var(--dim)]">
              {ev.time && pktDayKey(msOf(ev.time)) === pktDayKey(now) ? "aaj · PKT" : `${fmtPKTDate(ev.time)} · PKT`}
            </div>
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="rounded-md px-2 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wide" style={{ background: meta.bg, color: meta.color }}>
                {meta.label}
              </span>
              {ev.currency && (
                <span className="rounded-md border border-[var(--gold-dim)] px-2 py-0.5 font-mono text-[11px] font-bold" style={{ color: "var(--gold-bright)" }}>
                  {ev.currency}
                </span>
              )}
              {inBlackout && (
                <span className="signal-dot rounded-md bg-[var(--sell)] px-2 py-0.5 text-[10px] font-bold uppercase text-white">Blackout chal raha hai</span>
              )}
            </div>
            <h3 className="font-display mt-1.5 text-lg font-bold leading-snug">{ev.title}</h3>
            <p className="tnum mt-0.5 font-mono text-xs text-[var(--dim)]">
              {released
                ? `actual aa gaya${Number.isFinite(t) ? ` · ${humanDur(now - t)} pehle` : ""}`
                : Number.isFinite(t) && t > now
                  ? `${fmtCountdown(t - now)} mein aayegi`
                  : Number.isFinite(t)
                    ? "waqt ho gaya — actual ka wait hai, refresh dabao"
                    : ""}
            </p>
          </div>
        </div>

        {ev.affectedPairs.length > 0 && (
          <ul className="mt-2.5 flex flex-wrap gap-1.5" aria-label="Affected pairs">
            {ev.affectedPairs.map((p) => (
              <li key={p} className="rounded-full border border-[var(--border)] bg-[var(--surface-2)] px-2 py-0.5 font-mono text-[11px] font-semibold">
                {pairLabel(p)}
              </li>
            ))}
          </ul>
        )}

        {/* Forecast / previous / actual */}
        <div className="mt-3 grid grid-cols-3 overflow-hidden rounded-xl border border-[var(--border)] text-center">
          {(
            [
              ["Forecast", ev.forecast, "var(--text)"],
              ["Previous", ev.previous, "var(--dim)"],
              ["Actual", ev.actual, released ? "var(--gold-bright)" : "var(--dim)"],
            ] as const
          ).map(([label, val, color], i) => (
            <div key={label} className={`px-1 py-2.5 ${i > 0 ? "border-l border-[var(--border)]" : ""} ${label === "Actual" && released ? "bg-[var(--surface-2)]" : ""}`}>
              <div className="text-[10px] font-semibold uppercase tracking-[0.14em] text-[var(--dim)]">{label}</div>
              <div className="tnum mt-0.5 truncate font-mono text-lg font-bold" style={{ color }}>
                {val ?? "—"}
              </div>
            </div>
          ))}
        </div>
        {(ev.surpriseText || v?.surprise || noSurprise) && (
          <p className="mt-2 text-sm font-semibold leading-relaxed" style={{ color: noSurprise ? "var(--wait)" : "var(--text)" }}>
            {ev.surpriseText ?? (noSurprise && !v?.surprise ? "Actual forecast ke barabar aaya — koi surprise nahi, direction kamzor hai." : v?.surprise)}
          </p>
        )}
        {(ev.feedLagNote || v?.feedLagNote) && (
          <p className="mt-1 text-[11px] leading-relaxed text-[var(--dim)]">ℹ {ev.feedLagNote ?? v?.feedLagNote}</p>
        )}

        <div className="mt-3.5 space-y-3">
          {/* BLOCK 1 — NEWS CANDLE */}
          <CandleBlockShell title="1 · NEWS CANDLE" badge="Sab se zyada risk" tone="risky">
            <p className="text-xs font-semibold leading-relaxed" style={{ color: "var(--sell)" }}>
              Chhota size · andaza, confirmed nahi
            </p>
            {ev.newsCandle ? (
              <>
                <NewsBinaryRows rows={ev.newsCandle.binary} now={now} muted />
                <NewsForexRows rows={ev.newsCandle.forex} muted />
                {ev.newsCandle.forex.length > 0 && (
                  <p className="text-xs leading-relaxed text-[var(--dim)]">
                    {ev.newsCandle.slNote ?? "SL chaura hai — pehli spike tang SL kha jati hai."}
                  </p>
                )}
                {ev.newsCandle.note && <p className="text-xs leading-relaxed text-[var(--dim)]">{ev.newsCandle.note}</p>}
                <ConfidenceBar pct={ev.newsCandle.confidence} label={ev.newsCandle.confidenceLabel ?? "Kam"} weak={ev.newsCandle.confidence == null || ev.newsCandle.confidence < 55} />
              </>
            ) : (
              <p className="text-sm leading-relaxed text-[var(--dim)]">
                News-candle plan abhi nahi aaya — agli candle ka {released ? "plan" : "scenario"} neeche hai.
              </p>
            )}
          </CandleBlockShell>

          {/* BLOCK 2 — AGLI CANDLE */}
          <CandleBlockShell
            title="2 · AGLI CANDLE"
            badge={!released ? "Scenario" : waiting ? "Pehli candle ka wait" : weak ? "Kamzor" : "Dono mein mazboot"}
            tone={!released || waiting ? "neutral" : weak ? "risky" : "strong"}
          >
            {!released ? (
              <ScenarioView ev={ev} />
            ) : waiting && !nextBlock ? (
              <div className="text-center">
                <div className="text-3xl" aria-hidden="true">⏳</div>
                <p className="font-display mt-1 text-lg font-bold leading-snug">Pehli candle band honay ka intezaar karo</p>
                <p className="mt-1 text-sm text-[var(--dim)]">{ev.nextReason ?? "Spike/wick ki wajah se pehli candle par trade nahi — band honay par REFRESH dabao."}</p>
                {Number.isFinite(firstCloseMs) && firstCloseMs > now && (
                  <div className="tnum mt-2 font-mono text-3xl font-bold" style={{ color: "var(--wait)" }} role="timer">
                    {fmtCountdown(firstCloseMs - now)}
                  </div>
                )}
              </div>
            ) : nextBlock ? (
              <>
                {waiting && (
                  <p className="rounded-xl border px-3 py-2.5 text-sm font-medium leading-relaxed" style={{ borderColor: "var(--wait)", color: "var(--wait)" }}>
                    ⏳ Pehli candle band nahi hui — plan mumkin hai, abhi mat lagao.
                    {Number.isFinite(firstCloseMs) && firstCloseMs > now && (
                      <span className="tnum ml-1 font-mono font-bold">{fmtCountdown(firstCloseMs - now)}</span>
                    )}
                  </p>
                )}
                {weak && !waiting && (
                  <p className="rounded-xl border px-3 py-2.5 text-sm font-bold leading-relaxed" style={{ borderColor: "var(--sell)", color: "var(--sell)" }}>
                    ⚠ Kamzor signal — chhorna behtar, warna sab se chhota size.
                  </p>
                )}
                {!weak && !waiting && (
                  <p className="text-xs font-semibold" style={{ color: "var(--buy)" }}>
                    ✓ Pehli candle band ho gayi — ye dono blocks mein mazboot signal hai.
                  </p>
                )}
                <NewsBinaryRows rows={nextBlock.binary} now={now} muted={waiting} />
                <NewsForexRows rows={nextBlock.forex} muted={waiting} />
                {nextBlock.note && <p className="text-xs leading-relaxed text-[var(--dim)]">{nextBlock.note}</p>}
                <ConfidenceBar pct={nextBlock.confidence} label={nextBlock.confidenceLabel} weak={weak} />
              </>
            ) : (
              <p className="text-sm leading-relaxed">
                <strong>Koi saaf move nahi — trade skip.</strong>{" "}
                <span className="text-[var(--dim)]">
                  {v?.text ?? "Post-news signal abhi nahi aaya — refresh karo."}
                </span>
              </p>
            )}
          </CandleBlockShell>
        </div>
      </div>
    </article>
  );
}

// Server ka diya hua blackout window pehle; na aaya ho to high impact ke
// aas paas 15 minute ka ahtiyati window (card par banner isi se banta hai).
function blackoutWindow(ev: NewsEvent, now: number): { until: number } | null {
  const start = msOf(ev.blackoutStart);
  const end = msOf(ev.blackoutEnd);
  if (Number.isFinite(start) && Number.isFinite(end)) return now >= start && now <= end ? { until: end } : null;
  if (ev.impact !== "high") return null;
  const t = msOf(ev.time);
  if (!Number.isFinite(t)) return null;
  return now >= t - 10 * 60_000 && now <= t + 10 * 60_000 ? { until: t + 10 * 60_000 } : null;
}

function NewsPanel({ accessKey, deviceId, demoData }: { accessKey: string; deviceId: string; demoData: NewsData | null }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);
  // Panel khulne par ek fetch, phir sirf manual refresh. Countdown local
  // tick karta hai — koi auto-refresh loop nahi hai.
  const q = useQuery({
    queryKey: ["news-calendar"],
    queryFn: () => fetchNews({ key: accessKey, deviceId }),
    enabled: demoData == null,
    staleTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
  });
  const data = demoData ?? q.data ?? null;
  const events = data?.events ?? [];
  const rank = (ev: NewsEvent) => {
    const t = msOf(ev.time);
    if (blackoutWindow(ev, now) || (ev.actual != null && Number.isFinite(t) && now - t < 3 * 3600_000)) return 0;
    if (Number.isFinite(t) && t >= now) return 1;
    return 2;
  };
  const byImpact = (impact: Impact) =>
    events
      .filter((e) => e.impact === impact)
      .sort((a, b) => rank(a) - rank(b) || (msOf(a.time) || 0) - (msOf(b.time) || 0));
  const high = byImpact("high");
  const medium = byImpact("medium");
  const low = byImpact("low");
  const nextHigh = events
    .filter((e) => e.impact === "high" && msOf(e.time) > now)
    .sort((a, b) => msOf(a.time) - msOf(b.time))[0];
  const activeBlackout =
    data?.blackout != null
      ? { event: data.blackout.event, until: msOf(data.blackout.until), currency: data.blackout.currency }
      : (() => {
          const ev = events.find((e) => blackoutWindow(e, now));
          return ev ? { event: ev.title, until: blackoutWindow(ev, now)?.until ?? NaN, currency: ev.currency } : null;
        })();

  return (
    <section aria-label="News panel" className="mt-3">
      <div className="gold-card rounded-[var(--radius)] bg-[var(--surface)] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-display text-lg font-bold" style={{ color: "var(--gold-bright)" }}>
            Aaj Ki News <span className="text-sm font-medium text-[var(--dim)]">· Pakistan time (PKT)</span>
          </h2>
          {!demoData && (
            <button
              onClick={() => void q.refetch()}
              disabled={q.isFetching}
              className="rounded-xl border border-[var(--gold-dim)] bg-[var(--surface-2)] px-3.5 py-2 text-sm font-bold disabled:opacity-60"
              style={{ color: "var(--gold-bright)" }}
            >
              {q.isFetching ? "LA RAHA HAI…" : "↻ REFRESH"}
            </button>
          )}
        </div>
        <p className="mt-2 rounded-xl bg-[var(--surface-2)] px-3 py-2.5 text-sm leading-relaxed">
          Aam binary panel news mein <strong>band</strong> rehta hai — ye panel jaan boojh kar liya gaya <strong>alag risk</strong> hai.
        </p>
        {data?.source && (
          <p className="mt-2 text-[11px] text-[var(--dim)]">
            Source: {data.source}
            {data.asOf ? ` · ${fmtPKT(data.asOf)} PKT par liya gaya` : ""} · khud refresh nahi hota, actual ke liye
            REFRESH dabao.
          </p>
        )}
        {data?.feedLagNote && <p className="mt-1 text-[11px] leading-relaxed text-[var(--dim)]">ℹ {data.feedLagNote}</p>}

        {activeBlackout && (
          <div className="mt-3 overflow-hidden rounded-xl border-2" style={{ borderColor: "var(--sell)" }} role="alert">
            <div className="blackout-stripes h-2" aria-hidden="true" />
            <div className="px-3 py-3 text-center">
              <div className="font-display text-xl font-bold" style={{ color: "var(--sell)" }}>
                📰 NEWS BLACKOUT CHAL RAHA HAI
              </div>
              <p className="mt-1 text-sm leading-relaxed">
                {activeBlackout.currency ? `${activeBlackout.currency} · ` : ""}
                {activeBlackout.event ?? "Bari news"} — aam binary/forex panel se trade mat lo.
                {Number.isFinite(activeBlackout.until) && activeBlackout.until > now && (
                  <>
                    {" "}Safe <strong className="tnum font-mono">{fmtPKT(new Date(activeBlackout.until).toISOString())} PKT</strong> ke
                    baad (<span className="tnum font-mono">{fmtCountdown(activeBlackout.until - now)}</span> baki).
                  </>
                )}
              </p>
            </div>
          </div>
        )}

        {!activeBlackout && nextHigh && (
          <div className="mt-3 flex items-center gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface-2)] px-3 py-3">
            <div className="shrink-0 text-center">
              <div className="tnum font-mono text-2xl font-bold leading-none" style={{ color: "var(--sell)" }} role="timer">
                {fmtCountdown(msOf(nextHigh.time) - now)}
              </div>
              <div className="mt-1 text-[10px] uppercase tracking-wide text-[var(--dim)]">agli high news</div>
            </div>
            <div className="min-w-0 text-sm leading-snug">
              <strong>
                {nextHigh.currency ? `${nextHigh.currency} · ` : ""}
                {nextHigh.title}
              </strong>
              <span className="block text-xs text-[var(--dim)]">
                {fmtPKT(nextHigh.time)} PKT · {nextHigh.affectedPairs.slice(0, 4).map(pairLabel).join(", ")}
              </span>
            </div>
          </div>
        )}
      </div>

      {q.isPending && !demoData && (
        <div className="gold-card mt-3 rounded-[var(--radius)] bg-[var(--surface)] p-8 text-center" role="status">
          <p className="font-display text-lg font-bold" style={{ color: "var(--gold-bright)" }}>NEWS CALENDAR LA RAHA HAI…</p>
          <p className="mt-1 text-sm text-[var(--dim)]">Chand seconds lagein ge.</p>
        </div>
      )}

      {data && data.unavailable && events.length === 0 && (
        <div className="gold-card mt-3 rounded-[var(--radius)] bg-[var(--surface)] p-6 text-center" role="alert">
          <div className="text-4xl" aria-hidden="true">📰</div>
          <p className="font-display mt-2 text-xl font-bold">News data nahi aaya</p>
          <p className="mx-auto mt-1.5 max-w-md text-sm leading-relaxed text-[var(--dim)]">
            {data.error ?? "Calendar feed ne jawab nahi diya."} Thodi dair baad refresh karo.
          </p>
          {!demoData && (
            <button onClick={() => void q.refetch()} className="font-display mt-4 rounded-xl bg-[var(--accent)] px-5 py-3 font-bold text-[var(--on-accent)]">
              DOBARA TRY KARO
            </button>
          )}
        </div>
      )}

      {data && !data.unavailable && events.length === 0 && (
        <div className="gold-card mt-3 rounded-[var(--radius)] bg-[var(--surface)] p-6 text-center">
          <div className="text-4xl" aria-hidden="true">🌙</div>
          <p className="font-display mt-2 text-xl font-bold">Aaj koi bari news nahi hai</p>
          <p className="mx-auto mt-1.5 max-w-md text-sm leading-relaxed text-[var(--dim)]">
            Weekend ya khaali din lagta hai.
          </p>
          {data.nextEvent && (
            <p className="mx-auto mt-3 max-w-md rounded-xl bg-[var(--surface-2)] px-3 py-3 text-sm leading-relaxed">
              <span className="gold-label text-xs">Agli news</span>
              <span className="mt-1 block font-semibold">
                {data.nextEvent.currency ? `${data.nextEvent.currency} · ` : ""}
                {data.nextEvent.title}
              </span>
              <span className="tnum font-mono text-xs text-[var(--dim)]">
                {fmtPKTDate(data.nextEvent.time)} · {fmtPKT(data.nextEvent.time)} PKT
              </span>
            </p>
          )}
        </div>
      )}

      {high.length > 0 && (
        <>
          <h3 className="font-display mt-5 flex items-center gap-2 text-base font-bold">
            <span className="h-2.5 w-2.5 rounded-full" style={{ background: "var(--sell)" }} aria-hidden="true" />
            High impact — yehi market hilati hain
          </h3>
          <div className="mt-2.5 space-y-3">
            {high.map((ev) => (
              <NewsEventCard key={ev.id} ev={ev} now={now} />
            ))}
          </div>
        </>
      )}
      {medium.length > 0 && (
        <>
          <h3 className="font-display mt-5 flex items-center gap-2 text-base font-bold">
            <span className="h-2.5 w-2.5 rounded-full" style={{ background: "var(--wait)" }} aria-hidden="true" />
            Medium impact
          </h3>
          <div className="mt-2.5 space-y-3">
            {medium.map((ev) => (
              <NewsEventCard key={ev.id} ev={ev} now={now} />
            ))}
          </div>
        </>
      )}
      {low.length > 0 && (
        <details className="mt-5 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)]">
          <summary className="cursor-pointer px-4 py-3.5 font-display text-base font-bold text-[var(--dim)]">
            Low impact ({low.length}) — aam tor par trade ke qabil nahi
          </summary>
          <ul className="divide-y divide-[var(--border)] border-t border-[var(--border)] px-4">
            {low.map((ev) => (
              <li key={ev.id} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 py-2.5 text-sm text-[var(--dim)]">
                <span className="tnum shrink-0 font-mono font-semibold">{fmtPKT(ev.time)}</span>
                {ev.currency && <span className="shrink-0 font-mono text-xs font-bold">{ev.currency}</span>}
                <span className="min-w-0 flex-1">{ev.title}</span>
                <span className="tnum shrink-0 font-mono text-xs">
                  {ev.actual != null ? `actual ${ev.actual}` : ev.forecast != null ? `forecast ${ev.forecast}` : ""}
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// OTC panel — candles backend khud laata hai.
//
// Pehle yahan member chart ki candles haath se tap karta tha. Wo poora
// concept gaya: ab pair aur timeframe chuno, GENERATE dabao, aur server
// OTCharts ke Quotex book se asal candles la kar signal deta hai
// (server/src/otc-feed.ts). Broker ka koi login ya session is mein nahi
// hai, sirf feed ki apni key hai.
//
// Teen baatein is panel par sakht hain:
//   - Ek GENERATE, ek request. Panel kabhi poll nahi karta, kyunke feed ki
//     request quota hai aur poll karta panel usay kha jayega. Countdown
//     sirf phone ki ghari hai, network nahi.
//   - Koi percentage nahi. In tareeqon ka asal OTC candles par test abhi
//     hua hi nahi, aur live market ke numbers yahan lagana jhoot hoga.
//   - Key na ho, pair band ho, feed purani ho ya candles mein khaali jagah
//     ho to direction nahi banti. Nakli signal kabhi nahi.
// ---------------------------------------------------------------------------

// server/src/otc-feed.ts ki OTC_PAIRS wali hi list. Azan ki hidayat par
// abhi available paanch pairs sab se oopar hain aur un par star hai, taake
// member ko foran pata chalay ke signal kahan se aayega.
const OTC_AVAILABLE = new Set([
  "EUR/USD OTC", "GBP/USD OTC", "USD/JPY OTC", "AUD/USD OTC", "BTC/USD OTC",
]);
const OTC_PAIRS = [
  "EUR/USD OTC", "GBP/USD OTC", "USD/JPY OTC", "AUD/USD OTC", "BTC/USD OTC",
  "EUR/JPY OTC", "USD/CHF OTC", "NZD/USD OTC", "GBP/JPY OTC", "EUR/GBP OTC",
  "USD/CAD OTC", "Gold OTC", "USD/PKR OTC", "USD/INR OTC", "USD/BDT OTC",
  "USD/NGN OTC", "BRL/USD OTC", "AUD/CAD OTC", "AUD/JPY OTC", "EUR/CAD OTC",
] as const;

type OtcData = {
  pair: string;
  interval: string;
  intervalSec: number;
  state: "SIGNAL" | "NO_SETUP" | "CLOSED" | "NOT_CONNECTED" | "ERROR";
  message: string | null;
  detail: string | null;
  direction: Dir | null;
  provisional: boolean;
  entryAt: string | null;
  price: number | null;
  priceDecimals: number;
  payout: number | null;
  source: string | null;
  candleCount: number;
  fired: { name: string; direction: Dir; reason: string }[];
  candles: Candle[];
  note: string | null;
};

function normOtc(rawIn: unknown): OtcData | null {
  const r = asObj(rawIn);
  if (!hasKeys(r)) return null;
  const state = pStr(r, "state");
  return {
    pair: pStr(r, "pair") ?? "",
    interval: normInterval(pick(r, "interval")),
    intervalSec: pNum(r, "intervalSec") ?? 60,
    state: (["SIGNAL", "NO_SETUP", "CLOSED", "NOT_CONNECTED", "ERROR"].includes(state ?? "")
      ? state
      : "ERROR") as OtcData["state"],
    message: pStr(r, "message"),
    detail: pStr(r, "detail"),
    direction: parseDir(pick(r, "direction")),
    provisional: pBool(r, "provisional") ?? false,
    entryAt: pIso(r, "entryAt"),
    price: pNum(r, "price"),
    priceDecimals: pNum(r, "priceDecimals") ?? 5,
    payout: pNum(r, "payout"),
    source: pStr(r, "source"),
    candleCount: pNum(r, "candleCount") ?? 0,
    fired: pArr(r, "fired")
      .map((x) => {
        const o = asObj(x);
        const d = parseDir(pick(o, "direction"));
        const name = pStr(o, "name");
        return d && name ? { name, direction: d, reason: pStr(o, "reason") ?? "" } : null;
      })
      .filter((x): x is OtcData["fired"][number] => x != null),
    candles: pArr(r, "candles")
      .map((c) => {
        const o = asObj(c);
        const [t, op, h, l, cl] = [pNum(o, "t"), pNum(o, "o"), pNum(o, "h"), pNum(o, "l"), pNum(o, "c")];
        return t != null && op != null && h != null && l != null && cl != null ? { t, o: op, h, l, c: cl } : null;
      })
      .filter((c): c is Candle => c != null),
    note: pStr(r, "note"),
  };
}

/** Aakhri candles, jo feed ne dein. Koi candle ghari nahi jati. */
function OtcCandles({ candles, provisional }: { candles: Candle[]; provisional: boolean }) {
  const cs = candles.slice(-36);
  if (cs.length < 2) return null;
  const hi = Math.max(...cs.map((c) => c.h));
  const lo = Math.min(...cs.map((c) => c.l));
  const span = hi - lo || 1;
  const W = 360;
  const H = 120;
  const step = W / cs.length;
  const y = (v: number) => 6 + ((hi - v) / span) * (H - 12);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="mt-3 w-full rounded-xl border border-[var(--border)] bg-[var(--surface-2)]" role="img" aria-label={`Aakhri ${cs.length} OTC candles`}>
      {cs.map((c, i) => {
        const up = c.c >= c.o;
        const col = up ? "var(--buy)" : "var(--sell)";
        const x = i * step + step / 2;
        const bw = Math.max(2, step * 0.62);
        const lastOne = provisional && i === cs.length - 1;
        return (
          <g key={c.t} opacity={lastOne ? 0.55 : 1}>
            <line x1={x} x2={x} y1={y(c.h)} y2={y(c.l)} stroke={col} strokeWidth="1" />
            <rect
              x={x - bw / 2}
              y={y(Math.max(c.o, c.c))}
              width={bw}
              height={Math.max(1.5, Math.abs(y(c.o) - y(c.c)))}
              fill={col}
              strokeDasharray={lastOne ? "2 1.5" : undefined}
              stroke={lastOne ? "var(--gold)" : "none"}
            />
          </g>
        );
      })}
    </svg>
  );
}

function OtcPanel({ accessKey, deviceId }: { accessKey: string; deviceId: string }) {
  const [pair, setPair] = useState<string>(OTC_PAIRS[0]);
  const [interval, setIntervalSel] = useState<string>("1m");
  const [data, setData] = useState<OtcData | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  // Sirf ghari hai. Network par koi request is se nahi jati.
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  const generate = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const r = await callRaw("getOtcSignal", { pair, interval, key: accessKey, deviceId });
      if (r.status >= 500) throw new Error(`Server se jawab nahi mila (HTTP ${r.status}).`);
      const d = normOtc(pick(r.body, "data"));
      if (r.body.ok !== true || !d) {
        setError(pStr(r.body, "error", "message") ?? "OTC signal nahi mila. Dobara try karo.");
        setData(null);
      } else {
        setData(d);
      }
    } catch {
      setError("OTC signal nahi mila — internet check karke dobara try karo.");
      setData(null);
    } finally {
      setBusy(false);
    }
  };

  const stale = data != null && (data.pair !== pair || data.interval !== interval);
  const shown = stale ? null : data;
  const d = shown?.direction ?? null;
  const entryMs = msOf(shown?.entryAt);
  const withDir = d ? (shown?.fired.filter((f) => f.direction === d).length ?? 0) : 0;
  const against = d ? (shown?.fired.filter((f) => f.direction !== d).length ?? 0) : 0;

  return (
    <section aria-label="OTC panel" className="mt-3">
      <div className="gold-card rounded-[var(--radius)] bg-[var(--surface)] p-4">
        <div className="relative">
          <label htmlFor="otc-pair" className="gold-label text-sm">OTC Pair</label>
          <select id="otc-pair" value={pair} onChange={(e) => setPair(e.target.value)} className="dark-select mt-2 font-mono">
            {OTC_PAIRS.map((x) => (
              <option key={x} value={x}>{OTC_AVAILABLE.has(x) ? `★ ${x}` : x}</option>
            ))}
          </select>
          <span className="pointer-events-none absolute bottom-3.5 right-4 text-[var(--gold)]" aria-hidden="true">▾</span>
        </div>
        <span className="gold-label mt-3 block text-sm">Expiry</span>
        <TimeframePicker
          options={["1m", "5m", "10m", "15m", "30m"]}
          value={interval}
          onChange={setIntervalSel}
          label="OTC expiry"
        />
        <button
          onClick={() => void generate()}
          disabled={busy}
          className="font-display mt-3 w-full rounded-xl bg-[var(--accent)] px-2 py-3.5 text-base font-bold leading-tight text-[var(--on-accent)] disabled:opacity-60"
        >
          {busy ? "CANDLES AA RAHI HAIN…" : "GENERATE SIGNAL"}
        </button>
        <p className="mt-2 text-center text-xs text-[var(--dim)]">
          Candles backend khud layega — haath se kuch daalna nahi hai.
        </p>
        {stale && (
          <p className="mt-2 text-center text-sm" style={{ color: "var(--wait)" }}>
            Selection badal gayi hai — GENERATE SIGNAL dabao.
          </p>
        )}
      </div>

      {error && (
        <div className="gold-card mt-3 rounded-[var(--radius)] bg-[var(--surface)] p-6 text-center" role="alert">
          <p className="font-display text-lg font-bold">Data load nahi hua</p>
          <p className="mx-auto mt-1 max-w-md text-sm leading-relaxed text-[var(--dim)]">{error}</p>
          <button onClick={() => void generate()} className="font-display mt-4 rounded-xl bg-[var(--accent)] px-5 py-3 font-bold text-[var(--on-accent)]">
            DOBARA TRY KARO
          </button>
        </div>
      )}

      {!shown && !error && (
        <div className="gold-card mt-3 rounded-[var(--radius)] bg-[var(--surface)] p-4 text-center">
          <p className="font-display text-lg font-bold" style={{ color: "var(--gold-bright)" }}>OTC — Quotex ki asal candles</p>
          <p className="mx-auto mt-1.5 max-w-md text-sm leading-relaxed text-[var(--dim)]">
            Pair aur expiry chuno, phir GENERATE SIGNAL dabao. Bot usi waqt broker ki candles la kar setup
            parhay ga. OTC par koi Win% nahi dikhaya jata, kyunke in tareeqon ka asal OTC par test abhi hua
            hi nahi hai.
          </p>
        </div>
      )}

      {shown && shown.state === "SIGNAL" && d && (
        <section aria-label="OTC signal" className="mt-3 overflow-hidden rounded-[var(--radius)] border-2 bg-[var(--surface)] p-4" style={{ borderColor: dirColorOf(d) }}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-display text-xl font-bold">{shown.pair}</span>
            <span className="font-mono text-[11px] uppercase tracking-wide text-[var(--dim)]">
              OTC {shown.interval}{shown.payout != null ? ` · payout ${shown.payout}%` : ""}
            </span>
          </div>
          <div className="mt-3 text-center">
            <div className="font-display text-6xl font-bold leading-none" style={{ color: dirColorOf(d) }}>
              {dirWordFor("binary", d)}
            </div>
            <div className="mt-2 inline-block rounded-full px-3 py-1 text-sm font-bold uppercase tracking-wide text-white" style={{ background: dirColorOf(d) }}>
              {upDownOf(d)} {d === "BUY" ? "↑" : "↓"} · Expiry {expiryLabel(shown.interval)}
            </div>
            <p className="mt-2.5 text-sm text-[var(--dim)]">
              {withDir} {withDir === 1 ? "tareeqa" : "tareeqay"} is taraf
              {against ? `, ${against} dusri taraf` : ", dusri taraf koi nahi"}
              {shown.price != null && (
                <span className="tnum font-mono"> · price {fmtPrice(shown.price, shown.priceDecimals)}</span>
              )}
            </p>
            {Number.isFinite(entryMs) && (
              <div className="mt-3 rounded-[var(--radius)] bg-[var(--surface-2)] px-3 py-3.5">
                {entryMs > now ? (
                  <>
                    <div className="tnum font-mono text-4xl font-bold leading-none" style={{ color: dirColorOf(d) }} role="timer">
                      {fmtCountdown(entryMs - now)}
                    </div>
                    <p className="tnum mt-1.5 font-mono text-xs text-[var(--dim)]">
                      entry candle {fmtClock(new Date(entryMs).toISOString())} par
                    </p>
                  </>
                ) : (
                  <p className="font-display text-lg font-bold">Entry candle khul chuki hai — naya signal lo.</p>
                )}
              </div>
            )}
            {shown.provisional && entryMs > now && (
              <p className="mx-auto mt-2.5 max-w-md text-sm leading-relaxed" style={{ color: "var(--wait)" }}>
                Ye chalti candle par parha gaya hai, to band honay tak badal sakta hai. Entry se pehle aakhri
                lamhon mein ek dafa phir GENERATE kar ke tasdeeq kar lo.
              </p>
            )}
            <p className="mx-auto mt-2.5 max-w-md text-xs leading-relaxed text-[var(--dim)]">
              OTC ka apna test abhi nahi hua, is liye yahan koi Win% nahi hai. Size bohat chhota rakho.
            </p>
          </div>
          <OtcCandles candles={shown.candles} provisional={shown.provisional} />
          <Tafseel>
            {shown.fired.map((f) => (
              <p key={f.name}>
                <span className="font-bold" style={{ color: dirColorOf(f.direction) }}>
                  {f.direction === "BUY" ? "↑" : "↓"} {f.name}
                </span>
                {f.reason && <span className="block text-[var(--dim)]">{f.reason}</span>}
              </p>
            ))}
            {shown.detail && <p className="text-xs" style={{ color: "var(--wait)" }}>⚠ {shown.detail}</p>}
            {shown.note && <p className="text-xs leading-relaxed text-[var(--dim)]">{shown.note}</p>}
            <p className="tnum font-mono text-xs text-[var(--dim)]">
              {shown.candleCount} candles{shown.source ? ` · ${shown.source}` : ""}
            </p>
          </Tafseel>
        </section>
      )}

      {shown && shown.state !== "SIGNAL" && (
        <section aria-label="OTC jawab" className="mt-3 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-display text-xl font-bold">{shown.pair}</span>
            <span className="font-mono text-[11px] uppercase tracking-wide text-[var(--dim)]">OTC {shown.interval}</span>
          </div>
          <div className="mt-4 text-center">
            <div className="font-display text-2xl font-bold leading-tight" style={{ color: shown.state === "NOT_CONNECTED" ? "var(--gold-bright)" : "var(--dim)" }}>
              {shown.state === "NOT_CONNECTED" ? "OTC FEED CONNECT NAHI HAI"
                : shown.state === "CLOSED" ? "YE PAIR BAND HAI"
                : shown.state === "NO_SETUP" ? "ABHI SETUP NAHI BANA"
                : "CANDLES NAHI AAYEN"}
            </div>
            {shown.message && (
              <p className="mx-auto mt-2 max-w-md text-sm leading-relaxed text-[var(--dim)]">{shown.message}</p>
            )}
            {shown.state === "NO_SETUP" && Number.isFinite(entryMs) && entryMs > now && (
              <p className="tnum mt-2 font-mono text-sm text-[var(--dim)]">
                agli candle {fmtClock(new Date(entryMs).toISOString())} par
              </p>
            )}
          </div>
          {shown.candles.length > 0 && <OtcCandles candles={shown.candles} provisional={shown.provisional} />}
          {(shown.detail || shown.note || shown.fired.length > 0) && (
            <Tafseel>
              {shown.fired.map((f) => (
                <p key={f.name}>
                  <span className="font-bold" style={{ color: dirColorOf(f.direction) }}>
                    {f.direction === "BUY" ? "↑" : "↓"} {f.name}
                  </span>
                  {f.reason && <span className="block text-[var(--dim)]">{f.reason}</span>}
                </p>
              ))}
              {shown.detail && <p className="text-xs leading-relaxed text-[var(--dim)]">{shown.detail}</p>}
              {shown.note && <p className="text-xs leading-relaxed text-[var(--dim)]">{shown.note}</p>}
            </Tafseel>
          )}
        </section>
      )}
    </section>
  );
}

function ScanList({
  mode,
  interval,
  rows,
  errors,
  total,
  now,
  onOpen,
}: {
  mode: SignalMode;
  interval: string;
  rows: ScanRow[];
  errors: { symbol: string; error: string }[];
  total: number;
  now: number;
  onOpen: (row: ScanRow) => void;
}) {
  // Binary scan hamesha ranking deta hai. Pehle 5m weekday scans ke 18% aur
  // weekend ke 72% bilkul khaali aatay thay, aur member samajhta tha ke bot
  // toota hua hai. Lekin ranking khud jhoot bhi ban sakti hai: aadhe
  // weekday scans mein sab se behtar mauqa bhi KAMZOR hota hai, to upar
  // wali line wohi kehti hai aur KAMZOR rows sarmayi rehti hain.
  // Tartib sirf server ka `rank` hai (darja, phir score, stretch, ML
  // yaqeen) — purani mili-juli tartib kisi test se nahi guzri thi.
  const ranked = rows
    .filter((r) => r.tier && r.direction && !r.infoOnly)
    .sort((a, b) => (b.rank ?? 0) - (a.rank ?? 0));
  const info = rows.filter((r) => r.infoOnly && r.tier && r.direction);
  const blocked = rows.filter((r) => !r.tier || !r.direction);
  const maz = ranked.filter((r) => r.tier === "mazboot").length;
  const theek = ranked.filter((r) => r.tier === "theek").length;
  const best = ranked[0];

  const plans = rows.filter((r) => r.status === "confirmed" && r.forexPlan);
  const noPlan = rows.filter((r) => !(r.status === "confirmed" && r.forexPlan));

  const blockedRow = (r: ScanRow) => (
    <li key={r.symbol}>
      <button
        onClick={() => onOpen(r)}
        aria-label={`${pairLabel(r.symbol)} — wajah dekho`}
        className="w-full rounded-xl border px-3 py-2.5 text-left opacity-75"
        style={{ borderColor: r.reasonCode === "news_blackout" ? "var(--sell)" : "var(--border)" }}
      >
        <span className="flex items-center justify-between gap-2">
          <span className="font-display min-w-0 font-bold text-[var(--dim)]">
            {r.reasonCode === "news_blackout" ? "📰 " : "— "}{pairLabel(r.symbol)}
          </span>
          <span className="shrink-0 rounded-md bg-[var(--surface-2)] px-2 py-0.5 font-mono text-[10px] font-bold uppercase text-[var(--dim)]">
            {r.reasonCode === "market_closed" || r.stale ? "Band"
              : r.reasonCode === "news_blackout" ? "News"
              : r.reasonCode === "session_excluded" ? "Rollover"
              : r.reasonCode === "data_unreliable" ? "Feed"
              : mode === "forex" ? "Plan nahi" : "Data nahi"}
          </span>
        </span>
        <span className="mt-0.5 block text-xs leading-snug text-[var(--dim)]">
          {(r.reason ?? "Data nahi aaya.").split(". ")[0]?.replace(/\.$/, "")}.
        </span>
      </button>
    </li>
  );

  return (
    <section aria-label="Scan result" className="gold-card mt-3 rounded-[var(--radius)] bg-[var(--surface)] p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-display text-lg font-bold" style={{ color: "var(--gold-bright)" }}>
          {mode === "forex" ? `Forex Scan · ${interval}` : `Binary Scan · ${interval}`}
        </h2>
        <span className="tnum font-mono text-xs text-[var(--dim)]">
          {mode === "forex"
            ? `${plans.length} plan · ${noPlan.length} plan nahi / ${total}`
            : `${maz} mazboot · ${theek} theek · ${ranked.length - maz - theek} kamzor / ${total}`}
        </span>
      </div>

      {mode === "binary" && (
        <p className="mt-2.5 rounded-xl bg-[var(--surface-2)] px-3 py-3 text-sm font-semibold leading-relaxed">
          {ranked.length === 0
            ? "Is waqt kisi pair ka data nahi aaya — market band hai ya feed ruk gayi hai."
            : maz + theek === 0
              ? `Is waqt koi theek setup nahi hai — sab se qareeb ${best ? pairLabel(best.symbol) : "—"} hai, lekin wo bhi KAMZOR hai. Pehle number par hona sifarish nahi hai; thori dair baad dekho.`
              : `${maz ? `${maz} mazboot` : "Koi mazboot nahi"} · ${theek} theek · baqi kamzor. Sirf upar walay THEEK ya MAZBOOT par tayyari karo.`}
          {interval === "15m" && (
            <span className="mt-1 block text-xs font-medium text-[var(--dim)]">
              15m par mazboot darja hai hi nahi — model is timeframe par setups ko tarteeb nahi de pata.
            </span>
          )}
        </p>
      )}

      {mode === "binary" && ranked.length > 0 && (
        <ol className="mt-3 space-y-2">
          {ranked.map((r, i) => {
            const d = r.direction as Dir;
            const tier = r.tier as Tier;
            const kamzor = tier === "kamzor";
            const isBest = i === 0 && !kamzor;
            return (
              <li key={r.symbol}>
                <button
                  onClick={() => onOpen(r)}
                  aria-label={`${pairLabel(r.symbol)} kholo — ${TIER_META[tier].word}`}
                  className="w-full rounded-xl border px-3 py-2.5 text-left"
                  style={{
                    borderColor: isBest ? "var(--gold)" : "var(--border)",
                    borderWidth: isBest ? 2 : 1,
                    background: isBest ? "var(--surface-2)" : "transparent",
                    opacity: kamzor ? 0.72 : 1,
                  }}
                >
                  <div className="flex items-center gap-2.5">
                    <span
                      className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full font-mono text-sm font-bold"
                      style={{ background: isBest ? "var(--accent)" : "var(--surface-2)", color: isBest ? "var(--on-accent)" : "var(--dim)" }}
                    >
                      {i + 1}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-display text-base font-bold">{pairLabel(r.symbol)}</span>
                        {kamzor ? (
                          <span className="rounded-md border border-[var(--border)] px-2 py-0.5 font-mono text-[11px] font-bold" style={{ color: "#8a94a6" }}>
                            {dirWordFor("binary", d)} {d === "BUY" ? "↑" : "↓"}
                          </span>
                        ) : (
                          <span className="rounded-md px-2 py-0.5 font-mono text-[11px] font-bold text-white" style={{ background: dirColorOf(d) }}>
                            {dirWordFor("binary", d)} {upDownOf(d)} {d === "BUY" ? "↑" : "↓"}
                          </span>
                        )}
                        <TierBadge tier={tier} />
                      </div>
                      <p className="tnum mt-1 font-mono text-xs text-[var(--dim)]">
                        {kamzor
                          ? "is par trade mat lo"
                          : r.confirmAt
                            ? `tayyar raho · confirmation ${fmtClock(r.confirmAt)}${msOf(r.confirmAt) > now ? ` (${fmtCountdown(msOf(r.confirmAt) - now)})` : ""}`
                            : "tayyar raho · candle band honay par"}
                      </p>
                    </div>
                    <div className="shrink-0 text-right">
                      <div className="tnum whitespace-nowrap font-mono text-base font-bold" style={{ color: TIER_META[tier].color }}>
                        {r.tierStats ? `${r.tierStats.winPct.toFixed(1)}%` : "—"}
                      </div>
                      <div className="text-[10px] uppercase tracking-wide text-[var(--dim)]">darja test</div>
                    </div>
                  </div>
                </button>
              </li>
            );
          })}
        </ol>
      )}

      {mode === "binary" && info.length > 0 && (
        <>
          <h3 className="mt-4 text-sm font-bold text-[var(--dim)]">Maloomat ke liye — ranking se bahar</h3>
          <ul className="mt-2 space-y-1.5">
            {info.map((r) => (
              <li key={r.symbol} className="rounded-xl border border-[var(--border)] px-3 py-2.5 opacity-75">
                <span className="flex flex-wrap items-center gap-2">
                  <span className="font-display font-bold text-[var(--dim)]">{pairLabel(r.symbol)}</span>
                  {r.direction && (
                    <span className="font-mono text-[11px] font-bold" style={{ color: "#8a94a6" }}>
                      {r.direction === "BUY" ? "UPAR ↑" : "NEECHE ↓"}
                    </span>
                  )}
                  {r.tier && <TierBadge tier={r.tier} />}
                </span>
                <span className="mt-0.5 block text-xs text-[var(--dim)]">
                  DXY Quotex par trade nahi hota aur test mein us ke setups bhi kamzor thay, is liye ye sirf dollar ki simt dekhne ke liye hai.
                </span>
              </li>
            ))}
          </ul>
        </>
      )}

      {mode === "forex" && (
        <>
          {plans.length === 0 && (
            <p className="mt-3 rounded-xl bg-[var(--surface-2)] px-3 py-3 text-center text-sm font-semibold leading-relaxed">
              Is waqt {interval} par kisi pair par saaf setup nahi hai. Forex mein zabardasti ka plan sab se
              mehnga parta hai — agli candle dekho.
            </p>
          )}
          {plans.length > 0 && (
            <ol className="mt-3 space-y-2">
              {plans.map((r, i) => {
                const d = (r.direction ?? r.forexPlan?.direction) as Dir;
                return (
                  <li key={r.symbol}>
                    <button
                      onClick={() => onOpen(r)}
                      aria-label={`${pairLabel(r.symbol)} ka plan kholo`}
                      className="w-full rounded-xl border border-[var(--border)] px-3 py-3 text-left"
                    >
                      <div className="flex items-center gap-2.5">
                        <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--surface-2)] font-mono text-sm font-bold text-[var(--dim)]">{i + 1}</span>
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-display text-base font-bold">{pairLabel(r.symbol)}</span>
                            <span className="rounded-md px-2 py-0.5 font-mono text-[11px] font-bold text-white" style={{ background: dirColorOf(d) }}>{d}</span>
                            <span className="font-mono text-[11px] text-[var(--dim)]">stretch {r.strategyCount}/5</span>
                          </div>
                          {r.forexPlan && (
                            <p className="tnum mt-1 font-mono text-xs leading-relaxed">
                              {fmtPrice(r.forexPlan.entry, r.priceDecimals)} ·{" "}
                              <span style={{ color: "var(--sell)" }}>SL {fmtPrice(r.forexPlan.stopLoss, r.priceDecimals)}</span>
                              {r.forexPlan.tp1 != null && <span style={{ color: "var(--buy)" }}> · TP1 {fmtPrice(r.forexPlan.tp1, r.priceDecimals)}</span>}
                              {r.forexPlan.tp2 != null && <span style={{ color: "var(--buy)" }}> · TP2 {fmtPrice(r.forexPlan.tp2, r.priceDecimals)}</span>}
                            </p>
                          )}
                        </div>
                      </div>
                    </button>
                  </li>
                );
              })}
            </ol>
          )}
          <p className="mt-3 text-xs leading-relaxed" style={{ color: "var(--wait)" }}>
            Backtest mein ye plan har timeframe par spread ke baad munafa nahi deta tha — plan khol kar number parho.
          </p>
        </>
      )}

      {(() => {
        const rest = mode === "binary" ? blocked : noPlan;
        const band = rest.filter((r) => r.reasonCode === "market_closed" || r.stale);
        const doosray = rest.filter((r) => !band.includes(r));
        return (
          <>
            {doosray.length > 0 && (
              <>
                <h3 className="mt-4 text-sm font-bold text-[var(--dim)]">
                  {mode === "binary" ? "Rukawat — wajah ke saath" : "Plan nahi bana"}
                </h3>
                <ul className="mt-2 space-y-1.5">{doosray.map(blockedRow)}</ul>
              </>
            )}
            {band.length > 0 && (
              <div className="mt-4 rounded-xl border border-[var(--border)] px-3 py-3">
                <p className="text-sm font-bold text-[var(--dim)]">
                  Market band hai <span className="tnum font-mono text-xs">({band.length} pairs)</span>
                </p>
                <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">
                  Weekend ya session band hai, to in ki aakhri candle purani hai. Crypto 24/7 khula rehta hai.
                </p>
                <p className="mt-2 flex flex-wrap gap-1.5">
                  {band.map((r) => (
                    <span key={r.symbol} className="rounded-md bg-[var(--surface-2)] px-2 py-1 font-mono text-[11px] text-[var(--dim)]">
                      {pairLabel(r.symbol)}
                    </span>
                  ))}
                </p>
              </div>
            )}
          </>
        );
      })()}

      {errors.length > 0 && (
        <p className="mt-3 text-xs leading-relaxed" style={{ color: "var(--sell)" }}>
          Data nahi mila: {errors.map((e) => pairLabel(e.symbol)).join(", ")} — dobara scan karo.
        </p>
      )}
    </section>
  );
}

// Chart ke neeche ki tafseel — band rehti hai. Pehli screen par sirf signal.
function SignalDetails({ data, mode }: { data: SignalData; mode: SignalMode }) {
  const dec = data.priceDecimals;
  const d = data.status === "confirmed" ? data.signal.direction : null;
  const dZone = data.zones.demand[0];
  const sZone = data.zones.supply[0];
  return (
    <details className="gold-card mt-3 rounded-[var(--radius)] bg-[var(--surface)]">
      <summary className="cursor-pointer px-4 py-3.5 font-display text-base font-bold" style={{ color: "var(--gold-bright)" }}>
        Aur tafseel — zones, analysis, backtest, log
      </summary>
      <div className="space-y-4 border-t border-[var(--border)] p-4 text-sm leading-relaxed">
        <div className="grid grid-cols-2 gap-3">
          <StatBox label="Trend">
            <div className="font-display text-lg font-bold" style={{ color: data.trend === "UP" ? "var(--buy)" : data.trend === "DOWN" ? "var(--sell)" : "var(--wait)" }}>
              {data.trend === "UP" ? "UP ▲" : data.trend === "DOWN" ? "DOWN ▼" : "SIDEWAYS"}
            </div>
          </StatBox>
          <StatBox label="RSI (14)"><RsiGauge rsi={data.rsi} /></StatBox>
          <StatBox label="Support">
            <div className="tnum font-mono text-lg font-semibold" style={{ color: "var(--buy)" }}>
              {data.support != null ? fmtPrice(data.support, dec) : "—"}
            </div>
          </StatBox>
          <StatBox label="Resistance">
            <div className="tnum font-mono text-lg font-semibold" style={{ color: "var(--sell)" }}>
              {data.resistance != null ? fmtPrice(data.resistance, dec) : "—"}
            </div>
          </StatBox>
        </div>

        {(dZone || sZone) && (
          <div className="grid gap-2.5 sm:grid-cols-2">
            {dZone && (
              <div className="rounded-xl border px-3 py-2.5" style={{ borderColor: "var(--buy)" }}>
                <div className="text-[11px] font-bold uppercase tracking-wider" style={{ color: "var(--buy)" }}>Buyer Zone · Demand</div>
                <div className="tnum mt-0.5 font-mono font-semibold">{fmtPrice(dZone.bottom, dec)} – {fmtPrice(dZone.top, dec)}</div>
                {data.priceZone === "demand" && <p className="mt-1 text-xs text-[var(--dim)]">Price abhi isi zone ke andar hai.</p>}
              </div>
            )}
            {sZone && (
              <div className="rounded-xl border px-3 py-2.5" style={{ borderColor: "var(--sell)" }}>
                <div className="text-[11px] font-bold uppercase tracking-wider" style={{ color: "var(--sell)" }}>Seller Zone · Supply</div>
                <div className="tnum mt-0.5 font-mono font-semibold">{fmtPrice(sZone.bottom, dec)} – {fmtPrice(sZone.top, dec)}</div>
                {data.priceZone === "supply" && <p className="mt-1 text-xs text-[var(--dim)]">Price abhi isi zone ke andar hai.</p>}
              </div>
            )}
          </div>
        )}
        {d && ((d === "BUY" && data.priceZone === "supply") || (d === "SELL" && data.priceZone === "demand")) && (
          <p className="text-xs font-medium" style={{ color: "var(--wait)" }}>
            ⚠ Price signal ke khilaf wale zone mein hai — is trade mein risk zyada hai.
          </p>
        )}

        {data.signal.checks.length > 0 && data.status === "confirmed" && (
          <div>
            <h3 className="font-display font-bold">Strategy Scanner</h3>
            <ul className="mt-2 space-y-1.5">
              {data.signal.checks.map((c) => (
                <li key={c.label} className="flex items-center gap-2.5">
                  <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: c.state === "buy" ? "var(--buy)" : c.state === "sell" ? "var(--sell)" : "var(--wait)" }} />
                  <span>{c.label}</span>
                </li>
              ))}
            </ul>
            <p className="mt-2 text-xs leading-relaxed text-[var(--dim)]">
              Confirmation hamesha band (closed) candle par hoti hai. Setup na ho to bhi bot direction deta hai,
              lekin usay KAMZOR kehta hai aur us ka naapa hua Win% saath likhta hai — KAMZOR trade nahi hai.
            </p>
          </div>
        )}

        <div>
          <h3 className="font-display font-bold">Backtest</h3>
          <div className="mt-1"><BacktestLine data={data} mode={mode} /></div>
          <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">
            {data.backtest.note ??
              (mode === "forex"
                ? "Pichli candles par yehi analysis chala kar dekha gaya ke target pehle hit hua ya stop loss."
                : "Pichli candles par yehi analysis chala kar dekha gaya ke signal ke baad wali candle signal ki taraf band hui ya nahi.")}
            {data.poc != null && ` POC level (proxy) ${fmtPrice(data.poc, dec)}.`}
          </p>
        </div>

        {data.log.length > 0 && (
          <div>
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="font-display font-bold">Signal Log — {pairLabel(data.symbol)} {data.interval}</h3>
              {data.logStats.winPct != null && (
                <span className="tnum font-mono text-sm">
                  Live Win <strong style={{ color: winPctColor(data.logStats.winPct) }}>{data.logStats.winPct}%</strong>
                  <span className="text-[var(--dim)]"> ({data.logStats.wins}W / {data.logStats.losses}L)</span>
                </span>
              )}
            </div>
            <p className="mt-1 text-sm text-[var(--dim)]">
              Accuracy tracker (is pair/timeframe ke asal confirmed signals):{" "}
              {data.logStats.winPct7d != null ? <>7 din <strong className="tnum font-mono">{data.logStats.winPct7d}%</strong> ({data.logStats.n7d}) · </> : null}
              {data.logStats.winPct30d != null ? <>30 din <strong className="tnum font-mono">{data.logStats.winPct30d}%</strong> ({data.logStats.n30d}) · </> : null}
              maujooda losing streak <strong className="tnum font-mono">{data.logStats.losingStreak}</strong>
            </p>
            <ul className="mt-1 divide-y divide-[var(--border)]">
              {data.log.slice(0, 15).map((r) => (
                <li key={r.id} className="flex flex-wrap items-center gap-x-3 py-2">
                  <span className="font-display w-14 font-bold" style={{ color: dirColorOf(r.direction) }}>
                    {dirWordFor(mode, r.direction)} {r.direction === "BUY" ? "▲" : "▼"}
                  </span>
                  <span className="tnum font-mono">{fmtPrice(r.entryPrice, dec)}</span>
                  <span className="text-[var(--dim)]">{fmtTime(r.candleTime)}</span>
                  <span className="ml-auto font-mono text-xs font-semibold uppercase" style={{ color: r.outcome === "win" ? "var(--buy)" : r.outcome === "loss" ? "var(--sell)" : "var(--wait)" }}>
                    {r.outcome === "pending" ? "⏳ pending" : r.outcome}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}

        <p className="border-t border-[var(--border)] pt-3 text-xs leading-relaxed text-[var(--dim)]">
          Koi bot 100% accuracy nahi de sakta, aur yahan banaya hua confidence % bhi nahi dikhaya jata — jo Win%
          dikhta hai wo asal backtest se aata hai. Data: gold/silver live spot feed se, forex Yahoo Finance se, crypto Coinbase se, aur Coinbase band ho to Kraken se — source har signal par likha aata hai.
        </p>
      </div>
    </details>
  );
}

type DemoState = {
  mode: PanelMode;
  symbol?: string;
  interval?: string;
  data?: SignalData;
  scan?: { mode: SignalMode; interval: string; rows: ScanRow[] };
  news?: NewsData;
};

// ---------------------------------------------------------------------------
// Admin Panel — Settings ke andar ka section, sirf admin key se login par
// dikhta hai (server bhi har admin action par admin key check karta hai).
// Yahan har person ki alag member key banti hai; copy karke private bhejni hai.
// ---------------------------------------------------------------------------

function AdminPanel({ adminKey }: { adminKey: string }) {
  const [label, setLabel] = useState("");
  const [labelError, setLabelError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<number | null>(null);
  const [demoMinutes, setDemoMinutes] = useState(60);
  const [demoKey, setDemoKey] = useState<MemberKey | null>(null);
  const [demoBusy, setDemoBusy] = useState(false);
  const list = useQuery({
    queryKey: ["admin-keys"],
    queryFn: () => api.adminListKeys({ adminKey }),
  });
  const keys: MemberKey[] = list.data?.ok ? list.data.keys : [];

  // Stats strip: Admin Panel khulne par load hoti hain. Fail ho to dashes
  // dikhte hain — kabhi error popup nahi.
  const stats = useQuery({
    queryKey: ["admin-stats"],
    queryFn: () => api.adminStats({ adminKey }),
  });
  const st = stats.data?.ok ? stats.data : null;

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!label.trim()) {
      setLabelError("Pehle person ka naam/label likho — jaise Ahmed.");
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      const res = await api.adminCreateKey({ adminKey, label: label.trim() });
      if (res.ok && res.key) {
        setLabel("");
        setLabelError(null);
        setNotice(`${res.key.label} ki key ban gayi: ${res.key.keyCode} — copy karke sirf usi person ko private bhejo.`);
        await list.refetch();
      } else {
        setNotice("Key nahi bani — dobara try karo.");
      }
    } catch {
      setNotice("Key nahi bani — internet check karke dobara try karo.");
    } finally {
      setBusy(false);
    }
  };

  const copyKey = async (row: MemberKey) => {
    try {
      await navigator.clipboard.writeText(row.keyCode);
      setCopiedId(row.id);
      setNotice(`${row.label} ki key copy ho gayi.`);
    } catch {
      setNotice("Copy nahi hua — key upar card se manually copy kar lo.");
    }
  };

  // Demo key: aik key jo har device par chalti hai, time khatam hone par
  // khud band ho jati hai. Group mein share karne ke liye.
  const createDemo = async () => {
    setDemoBusy(true);
    setNotice(null);
    try {
      const res = await api.adminCreateKey({
        adminKey,
        label: "DEMO KEY",
        isDemo: true,
        expiresInMinutes: demoMinutes,
      });
      if (res.ok && res.key) {
        setDemoKey(res.key);
        setNotice(`Demo key ban gayi: ${res.key.keyCode} — group mein share karo.`);
        await list.refetch();
      } else {
        setNotice("Demo key nahi bani — dobara try karo.");
      }
    } catch {
      setNotice("Demo key nahi bani — internet check karke dobara try karo.");
    } finally {
      setDemoBusy(false);
    }
  };

  const toggleRevoke = async (row: MemberKey) => {
    setBusy(true);
    setNotice(null);
    try {
      await api.adminRevokeKey({ adminKey, id: row.id, revoked: row.status === "active" });
      setNotice(
        row.status === "active"
          ? `${row.label} ki key revoke ho gayi — ab is se login nahi hoga.`
          : `${row.label} ki key dobara active ho gayi.`,
      );
      await list.refetch();
    } catch {
      setNotice("Change nahi hua — dobara try karo.");
    } finally {
      setBusy(false);
    }
  };

  const resetDevice = async (row: MemberKey) => {
    setBusy(true);
    setNotice(null);
    try {
      await api.adminResetDevice({ adminKey, id: row.id });
      setNotice(`${row.label} ki device binding reset ho gayi — agli login par naya device bandh jayega.`);
      await list.refetch();
    } catch {
      setNotice("Reset nahi hua — dobara try karo.");
    } finally {
      setBusy(false);
    }
  };

  return (
        <section aria-label="Admin Panel — Keys" className="gold-card mt-4 rounded-[var(--radius)] bg-[var(--surface)] p-5">
          <h2 className="font-display text-center text-2xl font-bold" style={{ color: "var(--gold-bright)" }}>
            ADMIN PANEL — KEYS
          </h2>
          <p className="mt-1 text-center text-xs uppercase tracking-[0.2em] text-[var(--dim)]">
            Member Keys · Device Binding
          </p>
          <p className="mt-3 text-sm leading-relaxed text-[var(--dim)]">
            Har person ki <strong className="text-[var(--text)]">apni alag key</strong> banao aur sirf usi ko private
            bhejo. Key pehli login par us ke device se bandh jati hai — doosra device wahi key use nahi kar sakega.
          </p>

          {/* Stats strip — visits, members, signals. */}
          <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4" aria-label="Bot stats">
            <div className="rounded-xl border border-[var(--gold-dim)] bg-[var(--surface-2)] px-3 py-3 text-center">
              <div className="font-display text-2xl font-bold" style={{ color: "var(--gold-bright)" }}>
                {st ? st.totalVisits : "—"}
              </div>
              <div className="mt-0.5 text-[11px] font-bold uppercase tracking-wide text-[var(--dim)]">Total Visits</div>
            </div>
            <div className="rounded-xl border border-[var(--gold-dim)] bg-[var(--surface-2)] px-3 py-3 text-center">
              <div className="font-display text-2xl font-bold" style={{ color: "var(--gold-bright)" }}>
                {st ? st.todayVisits : "—"}
              </div>
              <div className="mt-0.5 text-[11px] font-bold uppercase tracking-wide text-[var(--dim)]">Aaj ke Visits</div>
            </div>
            <div className="rounded-xl border border-[var(--gold-dim)] bg-[var(--surface-2)] px-3 py-3 text-center">
              <div className="font-display text-2xl font-bold" style={{ color: "var(--gold-bright)" }}>
                {st ? `${st.activeMembers}/${st.totalMembers}` : "—"}
              </div>
              <div className="mt-0.5 text-[11px] font-bold uppercase tracking-wide text-[var(--dim)]">Members</div>
            </div>
            <div className="rounded-xl border border-[var(--gold-dim)] bg-[var(--surface-2)] px-3 py-3 text-center">
              <div className="font-display text-2xl font-bold" style={{ color: "var(--gold-bright)" }}>
                {st ? st.totalSignals : "—"}
              </div>
              <div className="mt-0.5 text-[11px] font-bold uppercase tracking-wide text-[var(--dim)]">Signals</div>
            </div>
          </div>

          {/* DEMO KEY — aik key jo har device par chalti hai, time khatam hone par khud band. */}
          <div className="mt-4 rounded-xl border border-dashed border-[var(--gold-dim)] bg-[var(--surface-2)] p-4">
            <h3 className="gold-label text-sm">Demo Key — Group Ke Liye</h3>
            <p className="mt-1.5 text-sm leading-relaxed text-[var(--dim)]">
              Aik key jo <strong className="text-[var(--text)]">har device par chalegi</strong> — time khatam hone par
              khud band ho jayegi. Group mein share karo; revoke bhi kar sakte ho.
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <label htmlFor="demo-expiry" className="text-sm font-bold text-[var(--dim)]">
                Time:
              </label>
              <select
                id="demo-expiry"
                value={demoMinutes}
                onChange={(e) => setDemoMinutes(Number(e.target.value))}
                className="rounded-xl border border-[var(--gold-dim)] bg-[var(--surface)] px-3 py-2.5 text-base font-bold text-[var(--text)] outline-none focus:border-[var(--gold)]"
              >
                <option value={10}>10 minute</option>
                <option value={30}>30 minute</option>
                <option value={60}>1 ghanta</option>
                <option value={180}>3 ghante</option>
                <option value={720}>12 ghante</option>
                <option value={1440}>24 ghante</option>
                <option value={4320}>3 din</option>
                <option value={10080}>7 din</option>
              </select>
              <button
                type="button"
                onClick={() => void createDemo()}
                disabled={demoBusy}
                className="font-display flex-1 rounded-xl bg-[var(--accent)] px-4 py-2.5 text-base font-bold text-[var(--on-accent)] disabled:opacity-60"
              >
                {demoBusy ? "Demo key ban rahi hai…" : "DEMO KEY BANAO"}
              </button>
            </div>
            {demoKey && (
              <div className="mt-3 rounded-xl border border-[var(--gold)] bg-[var(--surface)] p-3 text-center">
                <div className="font-mono text-lg font-bold tracking-wide" style={{ color: "var(--gold-bright)" }}>
                  {demoKey.keyCode}
                </div>
                <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">
                  Khatam: {fmtDateTime(demoKey.expiresAt)} tak · Har device par chalegi
                </p>
                <button
                  type="button"
                  onClick={() => void copyKey(demoKey)}
                  className="mt-2 rounded-full bg-[var(--accent)] px-3.5 py-1 text-sm font-bold text-[var(--on-accent)]"
                >
                  {copiedId === demoKey.id ? "Copy ho gayi ✓" : "Copy Demo Key"}
                </button>
              </div>
            )}
          </div>

          <form onSubmit={create} className="mt-4">
            <label htmlFor="member-label" className="gold-label text-sm">
              Nayi Key — Person Ka Naam
            </label>
            <input
              {...FIELDS.adminCreateKey.label}
              id="member-label"
              type="text"
              placeholder="Jaise: Ahmed"
              value={label}
              onChange={(e) => {
                setLabel(e.target.value);
                setLabelError(null);
              }}
              className="mt-2 w-full rounded-xl border border-[var(--gold-dim)] bg-[var(--surface-2)] px-4 py-3 text-base text-[var(--text)] outline-none focus:border-[var(--gold)]"
            />
            {labelError && (
              <p className="mt-2 text-sm" style={{ color: "var(--sell)" }} role="alert">
                {labelError}
              </p>
            )}
            <button
              type="submit"
              disabled={busy}
              className="font-display mt-3 w-full rounded-xl bg-[var(--accent)] py-3.5 text-lg font-bold text-[var(--on-accent)] disabled:opacity-60"
            >
              {busy ? "Key ban rahi hai…" : "NAYI KEY BANAO"}
            </button>
          </form>

          {notice && (
            <p className="mt-3 rounded-xl border border-dashed border-[var(--gold-dim)] px-3 py-2 text-center text-sm" style={{ color: "var(--gold-bright)" }} role="status">
              {notice}
            </p>
          )}

          <h3 className="gold-label mt-6 text-sm">Saari Member Keys ({keys.length})</h3>
          {list.isPending ? (
            <p className="mt-3 text-center text-sm" style={{ color: "var(--gold-bright)" }}>
              KEYS LOAD HO RAHI HAIN…
            </p>
          ) : keys.length === 0 ? (
            <p className="mt-3 text-sm leading-relaxed text-[var(--dim)]">
              Abhi koi member key nahi bani. Upar naam likh kar pehli key banao.
            </p>
          ) : (
            <ul className="mt-3 space-y-3">
              {keys.map((row) => (
                <li key={row.id} className="rounded-xl border border-[var(--border)] bg-[var(--surface-2)] p-3.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-display text-base font-bold">{row.label}</span>
                    <span
                      className="rounded-full px-2 py-0.5 text-[11px] font-bold uppercase tracking-wide"
                      style={{
                        background: row.status === "active" ? "var(--buy)" : "var(--sell)",
                        color: "#fff",
                      }}
                    >
                      {row.status === "active" ? "Active" : "Revoked"}
                    </span>
                    {row.isDemo && (
                      <span
                        className="rounded-full px-2 py-0.5 text-[11px] font-bold uppercase tracking-wide"
                        style={{ background: "var(--gold-bright)", color: "#221a00" }}
                      >
                        Demo
                      </span>
                    )}
                    <span className="ml-auto font-mono text-sm font-bold" style={{ color: "var(--gold-bright)" }}>
                      {row.keyCode}
                    </span>
                  </div>
                  <p className="mt-1.5 text-xs leading-relaxed text-[var(--dim)]">
                    Device: {row.deviceBound ? `bandha hua (${row.deviceShort}…)` : "abhi kisi device se nahi bandhi"} ·
                    Use: {row.useCount} baar · Aakhri use: {fmtDateTime(row.lastUsedAt)} · Bani: {fmtDateTime(row.createdAt)}
                  </p>
                  {row.isDemo && (
                    <p className="mt-1 text-xs leading-relaxed" style={{ color: "var(--gold-bright)" }}>
                      Demo · Har device par chalti hai ·{" "}
                      {row.expiresAt
                        ? Date.now() > new Date(row.expiresAt).getTime()
                          ? `Time khatam (${fmtDateTime(row.expiresAt)})`
                          : `${fmtDateTime(row.expiresAt)} tak`
                        : "Koi time limit nahi"}
                    </p>
                  )}
                  <div className="mt-2.5 flex flex-wrap gap-2">
                    <button
                      onClick={() => void copyKey(row)}
                      aria-label={`${row.label} ki key copy karo`}
                      className="rounded-full bg-[var(--accent)] px-3.5 text-sm font-bold text-[var(--on-accent)]"
                    >
                      {copiedId === row.id ? "Copy ho gayi ✓" : "Copy Key"}
                    </button>
                    <button
                      onClick={() => void toggleRevoke(row)}
                      disabled={busy}
                      aria-label={row.status === "active" ? `${row.label} ki key revoke karo` : `${row.label} ki key dobara active karo`}
                      className="rounded-full border border-[var(--sell)] px-3.5 text-sm font-semibold disabled:opacity-60"
                      style={{ color: row.status === "active" ? "var(--sell)" : "var(--buy)", borderColor: row.status === "active" ? "var(--sell)" : "var(--buy)" }}
                    >
                      {row.status === "active" ? "Revoke Karo" : "Dobara Active Karo"}
                    </button>
                    <button
                      onClick={() => void resetDevice(row)}
                      disabled={busy || !row.deviceBound}
                      aria-label={`${row.label} ki device binding reset karo`}
                      className="rounded-full border border-[var(--gold-dim)] px-3.5 text-sm font-semibold text-[var(--dim)] disabled:opacity-50"
                    >
                      Device Reset
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}

        </section>
  );
}


// ---------------------------------------------------------------------------
// App
// ---------------------------------------------------------------------------

export function App() {
  const [demo] = useState<DemoState | null>(null);
  const [role, setRole] = useState<"admin" | "member" | null>(demo ? "member" : null);
  const [deviceId] = useState<string>(() => getDeviceId());
  const [accessKey, setAccessKey] = useState("");
  const [keyInput, setKeyInput] = useState("");
  const [keyError, setKeyError] = useState<string | null>(null);
  const [checkingKey, setCheckingKey] = useState(false);
  const [referralLink] = useState<string>(
    () => REFERRAL_LINKS[Math.floor(Math.random() * REFERRAL_LINKS.length)] ?? REFERRAL_LINKS[0],
  );
  const waUidLink = `https://wa.me/${WHATSAPP_NUMBER}?text=${encodeURIComponent("Assalam-o-Alaikum, meri Quotex UID: ")}`;

  const [mode, setMode] = useState<PanelMode>(demo?.mode ?? "binary");
  const isForex = mode === "forex";
  const signalMode: SignalMode = isForex ? "forex" : "binary";
  const [symbol, setSymbol] = useState<SymbolId>((demo?.symbol as SymbolId) ?? "XAU/USD");
  // Binary aur forex ke timeframe alag yaad rehte hain — forex par 1m/5m hai hi nahi.
  const [binaryIv, setBinaryIv] = useState<string>(demo?.mode === "binary" ? (demo.interval ?? "1m") : "1m");
  const [forexIv, setForexIv] = useState<string>(demo?.mode === "forex" ? (demo.interval ?? "15m") : "15m");
  const interval = isForex ? forexIv : binaryIv;
  const setIntervalSel = (iv: string) => (isForex ? setForexIv(iv) : setBinaryIv(iv));

  const [active, setActive] = useState<{ symbol: SymbolId; interval: string; mode: SignalMode; nonce: number } | null>(null);
  const [scan, setScan] = useState<{
    running: boolean;
    done: number;
    total: number;
    mode: SignalMode;
    interval: string;
    rows: ScanRow[];
    errors: { symbol: string; error: string }[];
  } | null>(
    demo?.scan
      ? { running: false, done: demo.scan.rows.length, total: demo.scan.rows.length, mode: demo.scan.mode, interval: demo.scan.interval, rows: demo.scan.rows, errors: [] }
      : null,
  );
  const signalRef = useRef<HTMLDivElement | null>(null);
  const signalScrollPendingRef = useRef(false);
  const [sound, setSound] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [nowTick, setNowTick] = useState(() => Date.now());
  const audioRef = useRef<AudioContext | null>(null);
  const beepedRef = useRef<string>("");

  const query = useQuery({
    queryKey: ["signal", active?.symbol, active?.interval, active?.mode, active?.nonce],
    queryFn: async () => {
      if (!active) throw new Error("Pehle GENERATE SIGNAL dabao.");
      return callSignalAction("getSignal", {
        symbol: active.symbol,
        interval: active.interval,
        mode: active.mode,
        key: accessKey,
        deviceId,
      });
    },
    enabled: active != null && role != null && !demo,
    // AUTO-REFRESH BAND: naya signal sirf user ke click par. Wahid istisna
    // pre-alert ki ek scheduled confirm fetch hai, jo neeche hai.
    staleTime: Infinity,
    gcTime: Infinity,
    refetchOnMount: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
  });

  const selectionChanged =
    !demo && active != null && (active.symbol !== symbol || active.interval !== interval || active.mode !== signalMode);
  const resp = query.data;
  const baseData: SignalData | null = demo?.data
    ? demo.data
    : resp?.ok && resp.data != null && !selectionChanged && active
      ? normSignalData(resp.data, active.mode)
      : null;
  const generating = active != null && query.isPending && !demo;
  const dataMode: SignalMode = demo?.data ? (demo.mode === "forex" ? "forex" : "binary") : (active?.mode ?? signalMode);

  // ---- Pre-alert ki ek confirm fetch --------------------------------------
  const [confirm, setConfirm] = useState<{
    key: string;
    phase: "waiting" | "checking" | "failed" | "stale_feed" | "done";
    data: SignalData | null;
    cancelled: boolean;
    note: string | null;
    error: string | null;
  } | null>(null);
  const confirmStartedRef = useRef<string>("");
  const activeKey = demo ? "demo" : active ? `${active.nonce}` : "";
  const confirmForThis = confirm && confirm.key === activeKey ? confirm : null;
  const data: SignalData | null = confirmForThis?.data ?? baseData;

  const doConfirm = async () => {
    if (!baseData || !activeKey) return;
    const pre = baseData.preAlert;
    setConfirm({ key: activeKey, phase: "checking", data: null, cancelled: false, note: null, error: null });
    if (demo) {
      const d = pre?.direction ?? "BUY";
      setConfirm({
        key: activeKey, phase: "done", cancelled: false, note: null, error: null,
        data: { ...baseData, status: "confirmed", signal: { ...baseData.signal, direction: d } },
      });
      return;
    }
    if (!active) return;
    try {
      // Ek confirmation sequence: feed ne band candle na di ho
      // (CONFIRM_PENDING) to server ke kahe waqt par zyada se zyada 3 dafa
      // wahi confirm dohrata hai. Ye refresh loop nahi hai.
      let r = await callSignalAction("getSignal", {
        symbol: active.symbol, interval: active.interval, mode: active.mode,
        key: accessKey, deviceId, confirm: true, confirmCandleAt: baseData.signal.candleTime,
      });
      for (let attempt = 0; attempt < 3 && r.ok && r.data != null; attempt++) {
        const probe = normSignalData(r.data, active.mode);
        if (!probe.confirmPending) break;
        await new Promise((res) => window.setTimeout(res, probe.confirmRetryAfterMs ?? 2000));
        r = await callSignalAction("getSignal", {
          symbol: active.symbol, interval: active.interval, mode: active.mode,
          key: accessKey, deviceId, confirm: true, confirmCandleAt: baseData.signal.candleTime,
        });
      }
      if (!r.ok || r.data == null) {
        setConfirm({ key: activeKey, phase: "failed", data: null, cancelled: false, note: null, error: r.error ?? "Confirm check nahi ho saka." });
        return;
      }
      const nd = normSignalData(r.data, active.mode);
      if (nd.status === "pre_alert") {
        // Feed late hai. Loop nahi chalega — user khud ek dafa aur dabayega.
        setConfirm({ key: activeKey, phase: "stale_feed", data: null, cancelled: false, note: null, error: null });
      } else if (nd.status === "no_trade" || nd.status === "cancelled" || nd.status === "news_blackout") {
        // Sirf rukawat cancel hai. Darja girna ya candle ulti band hona
        // cancel nahi hai — wo jawab hai, aur card usay saaf kehta hai.
        setConfirm({ key: activeKey, phase: "done", data: nd, cancelled: true, note: nd.reason, error: null });
      } else {
        setConfirm({ key: activeKey, phase: "done", data: nd, cancelled: false, note: null, error: null });
      }
    } catch {
      setConfirm({ key: activeKey, phase: "failed", data: null, cancelled: false, note: null, error: "Confirm check nahi ho saka — internet check karo." });
    }
  };
  const doConfirmRef = useRef(doConfirm);
  doConfirmRef.current = doConfirm;

  // Dependencies sirf stable values hain, baseData nahi. baseData har render
  // par naya object banta hai aur countdown har second render karta hai, to
  // [baseData] wali dependency cleanup se timeout har second kaat deti thi
  // aur confirm kabhi chalta hi nahi tha (19 Dec live SOL test mein pakra).
  // KAMZOR par confirm schedule nahi hota. Countdown aur khud aane wali
  // confirmation dono dawat hain, aur KAMZOR trade nahi hai.
  const preAlertConfirmAt =
    baseData?.status === "pre_alert" && baseData.tier !== "kamzor"
      ? (baseData.preAlert?.confirmAt ?? baseData.confirmAt ?? null)
      : null;
  useEffect(() => {
    if (!preAlertConfirmAt || !activeKey) return;
    if (confirmStartedRef.current === activeKey) return;
    const confirmMs = msOf(preAlertConfirmAt);
    if (!Number.isFinite(confirmMs)) return;
    confirmStartedRef.current = activeKey;
    // Candle close ke 2 second baad, taake feed mein band candle aa jaye. Ek hi fetch.
    const delay = Math.max(0, confirmMs + 2000 - Date.now());
    const id = window.setTimeout(() => void doConfirmRef.current(), delay);
    return () => window.clearTimeout(id);
  }, [preAlertConfirmAt, activeKey]);

  useEffect(() => {
    const id = window.setInterval(() => setNowTick(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    if (!demo) api.trackVisit({ deviceId }).catch(() => {});
  }, [deviceId, demo]);

  // Beep sirf confirmed signal par
  useEffect(() => {
    if (!data || data.status !== "confirmed" || !sound) return;
    const k = `${activeKey}|${data.symbol}|${data.entryAt}`;
    if (beepedRef.current === k) return;
    beepedRef.current = k;
    try {
      audioRef.current ??= new AudioContext();
      const ac = audioRef.current;
      const osc = ac.createOscillator();
      const gain = ac.createGain();
      osc.frequency.value = data.signal.direction === "BUY" ? 880 : 520;
      gain.gain.value = 0.12;
      osc.connect(gain).connect(ac.destination);
      osc.start();
      osc.stop(ac.currentTime + 0.35);
    } catch {
      /* sound optional hai */
    }
  }, [data, sound, activeKey]);

  useEffect(() => {
    if (data && signalScrollPendingRef.current) {
      signalScrollPendingRef.current = false;
      signalRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }, [data]);

  const unlock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!keyInput.trim()) {
      setKeyError("Pehle access key likho.");
      return;
    }
    setCheckingKey(true);
    setKeyError(null);
    try {
      const res = await api.verifyKey({ key: keyInput, deviceId });
      if (res.ok && res.role) {
        setAccessKey(keyInput.trim());
        setRole(res.role);
        setKeyInput("");
      } else {
        setKeyError("Key accept nahi hui — apni personal key check karke dobara likho. Phone badla hai to admin se rabta karo.");
      }
    } catch {
      setKeyError("Check nahi ho saka — internet check karke dobara try karo.");
    } finally {
      setCheckingKey(false);
    }
  };

  const lock = () => {
    setSettingsOpen(false);
    setRole(null);
    setAccessKey("");
    setActive(null);
    setScan(null);
    setConfirm(null);
    setKeyError(null);
  };

  const generate = () => {
    signalScrollPendingRef.current = true;
    setConfirm(null);
    // Purana scan naye signal ke neeche parha rahay to do waqton ki baatein
    // ek screen par mil jaati hain.
    setScan(null);
    confirmStartedRef.current = "";
    setActive({ symbol, interval, mode: signalMode, nonce: Date.now() });
  };

  // Scan ka cache, timeframe ke hisaab se 2 minute. KAMZOR ke neeche wali
  // "behtar mauqa" line aur SB PAIRS SCAN ek hi scan use karte hain, warna
  // har GENERATE par 21 pairs dobara fetch hotay.
  const scanCacheRef = useRef(new Map<string, { at: number; rows: ScanRow[] }>());
  const fetchScanRows = async (
    scanMode: SignalMode,
    scanInterval: string,
    onProgress?: (done: number, rows: ScanRow[], errors: { symbol: string; error: string }[]) => void,
  ) => {
    const rows: ScanRow[] = [];
    const errors: { symbol: string; error: string }[] = [];
    let done = 0;
    let idx = 0;
    const worker = async () => {
      while (idx < ALL_PAIRS.length) {
        const pair = ALL_PAIRS[idx++];
        if (!pair) break;
        try {
          // Server ka scanPair sirf binary hai; forex scan wahi getSignal
          // chalata hai taake scan aur signal screen kabhi ikhtilaf na karein.
          const res = await callSignalAction(scanMode === "forex" ? "getSignal" : "scanPair", { symbol: pair, interval: scanInterval, mode: scanMode, key: accessKey, deviceId });
          if (res.ok && res.data != null) rows.push(normScanRow(res.data, scanMode));
          else errors.push({ symbol: pair, error: res.error ?? "Data nahi mila" });
        } catch {
          errors.push({ symbol: pair, error: "Data load nahi hua" });
        }
        done++;
        onProgress?.(done, [...rows], [...errors]);
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
    if (scanMode === "binary") scanCacheRef.current.set(scanInterval, { at: Date.now(), rows });
    return { rows, errors, done };
  };

  const runScan = async () => {
    if (scan?.running) return;
    const scanInterval = interval;
    const scanMode = signalMode;
    setActive(null);
    setConfirm(null);
    const total = ALL_PAIRS.length;
    setScan({ running: true, done: 0, total, mode: scanMode, interval: scanInterval, rows: [], errors: [] });
    const { rows, errors, done } = await fetchScanRows(scanMode, scanInterval, (d, r, e) =>
      setScan({ running: d < total, done: d, total, mode: scanMode, interval: scanInterval, rows: r, errors: e }),
    );
    setScan({ running: false, done, total, mode: scanMode, interval: scanInterval, rows, errors });
  };

  const openScanPair = (row: ScanRow) => {
    const pair = row.symbol as SymbolId;
    const iv = normInterval(row.interval, interval);
    const m = scan?.mode ?? signalMode;
    setMode(m);
    setSymbol(pair);
    if (m === "forex") setForexIv(iv);
    else setBinaryIv(iv);
    setConfirm(null);
    confirmStartedRef.current = "";
    signalScrollPendingRef.current = true;
    if (!demo) setActive({ symbol: pair, interval: iv, mode: m, nonce: Date.now() });
  };

  // ---- "Behtar mauqa kahan hai" ------------------------------------------
  // KAMZOR ya rukawat ke baad pas-e-parda wohi scan chalta hai jo button
  // chalata hai, 2 minute cache ke saath. getSignal ko 21 pairs fetch nahi
  // karne chahiyein, aur member ko khaali screen bhi nahi milni chahiye.
  const [betterRows, setBetterRows] = useState<{ key: string; loading: boolean; rows: ScanRow[] | null } | null>(null);
  const needBetter =
    !demo && dataMode === "binary" && data != null &&
    (data.tier === "kamzor" || data.status === "no_trade" || data.status === "news_blackout");
  const betterKey = needBetter && data ? `${activeKey}|${data.interval}|${data.symbol}` : "";
  const betterInterval = needBetter && data ? data.interval : "";
  useEffect(() => {
    if (!betterKey || !betterInterval) return;
    const cached = scanCacheRef.current.get(betterInterval);
    if (cached && Date.now() - cached.at < 120_000) {
      setBetterRows({ key: betterKey, loading: false, rows: cached.rows });
      return;
    }
    let live = true;
    setBetterRows({ key: betterKey, loading: true, rows: null });
    void fetchScanRows("binary", betterInterval)
      .then(({ rows }) => { if (live) setBetterRows({ key: betterKey, loading: false, rows }); })
      .catch(() => { if (live) setBetterRows({ key: betterKey, loading: false, rows: [] }); });
    return () => { live = false; };
    // fetchScanRows har render par naya banta hai; key hi asal dependency hai.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [betterKey, betterInterval]);
  const better: BetterPair =
    betterRows && betterRows.key === betterKey
      ? {
          loading: betterRows.loading,
          checked: !betterRows.loading,
          best:
            (betterRows.rows ?? [])
              .filter((r) => r.tier && r.direction && !r.infoOnly && r.symbol !== data?.symbol)
              .sort((a, b) => (b.rank ?? 0) - (a.rank ?? 0))[0] ?? null,
        }
      : null;
  // Pre-alert ka darja, taake confirm card keh sakay ke kya badla.
  const wasPre =
    confirmForThis?.phase === "done" && baseData
      ? { tier: baseData.tier, direction: baseData.preAlert?.direction ?? null }
      : null;

  if (!role) {
    return (
      <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
        <SafeAreaTopScrim backgroundColor="var(--bg)" />
        <main className="mx-auto flex min-h-[100dvh] w-full max-w-md flex-col items-center justify-center px-4 pb-10">
          <Logo />
          <div className="gold-card mt-6 w-full rounded-[var(--radius)] bg-[var(--surface)] p-6">
            <h1 className="font-display text-center text-3xl font-bold" style={{ color: "var(--gold-bright)" }}>
              AZAN TRADES BOT
            </h1>
            <p className="mt-1.5 text-center text-xs uppercase tracking-[0.25em] text-[var(--dim)]">
              BINARY / FOREX SIGNAL ENGINE
            </p>
            <p className="mt-4 text-center text-sm leading-relaxed text-[var(--dim)]">
              Live <strong className="text-[var(--text)]">binary (CALL / PUT)</strong> aur{" "}
              <strong className="text-[var(--text)]">forex (Entry · SL · TP)</strong> signals ke liye apni{" "}
              <strong className="text-[var(--text)]">personal key</strong> likho.
              Har person ki key alag hai aur usi ke device par chalti hai.
            </p>
            <form onSubmit={unlock} className="mt-5">
              <label htmlFor="access-key" className="gold-label text-sm">
                Apni Personal Key
              </label>
              <input
                {...FIELDS.verifyKey.key}
                id="access-key"
                type="password"
                autoComplete="off"
                autoCapitalize="characters"
                placeholder="AZN-XXXX-XXXX"
                value={keyInput}
                onChange={(e) => {
                  setKeyInput(e.target.value);
                  setKeyError(null);
                }}
                className="mt-2 w-full rounded-xl border border-[var(--gold-dim)] bg-[var(--surface-2)] px-4 py-3.5 font-mono text-base text-[var(--text)] outline-none focus:border-[var(--gold)]"
              />
              {keyError && (
                <p className="mt-2 text-sm" style={{ color: "var(--sell)" }} role="alert">
                  {keyError}
                </p>
              )}
              <button
                type="submit"
                disabled={checkingKey}
                className="font-display mt-4 w-full rounded-xl bg-[var(--accent)] py-4 text-lg font-bold tracking-wide text-[var(--on-accent)] disabled:opacity-60"
              >
                {checkingKey ? "KEY CHECK HO RAHI HAI…" : "BOT KHOLO"}
              </button>
            </form>
            <section
              aria-label="Key kaise lein"
              className="mt-5 rounded-xl border border-dashed border-[var(--gold-dim)] bg-[var(--surface-2)] p-4"
            >
              <h2
                className="font-display text-center text-base font-bold tracking-wide"
                style={{ color: "var(--gold-bright)" }}
              >
                KEY KAISE LEIN?
              </h2>
              <ol className="mt-3 space-y-4 text-sm leading-relaxed text-[var(--text)]">
                <li className="flex gap-2.5">
                  <span
                    aria-hidden="true"
                    className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-[var(--gold)] text-xs font-bold"
                    style={{ color: "var(--gold-bright)" }}
                  >
                    1
                  </span>
                  <span className="min-w-0 flex-1">
                    Neeche wale link se Quotex account banao.
                    <a
                      href={referralLink}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="font-display mt-2 block w-full rounded-xl bg-[var(--accent)] py-3 text-center text-base font-bold tracking-wide text-[var(--on-accent)]"
                    >
                      QUOTEX ACCOUNT BANAO
                    </a>
                  </span>
                </li>
                <li className="flex gap-2.5">
                  <span
                    aria-hidden="true"
                    className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-[var(--gold)] text-xs font-bold"
                    style={{ color: "var(--gold-bright)" }}
                  >
                    2
                  </span>
                  <span className="min-w-0 flex-1">Kam se kam $50 deposit karo.</span>
                </li>
                <li className="flex gap-2.5">
                  <span
                    aria-hidden="true"
                    className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-[var(--gold)] text-xs font-bold"
                    style={{ color: "var(--gold-bright)" }}
                  >
                    3
                  </span>
                  <span className="min-w-0 flex-1">
                    Apni UID WhatsApp par bhejo.
                    <a
                      href={waUidLink}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="font-display mt-2 block w-full rounded-xl border border-[var(--gold)] py-3 text-center text-base font-bold tracking-wide"
                      style={{ color: "var(--gold-bright)" }}
                    >
                      UID WHATSAPP PAR BHEJO
                    </a>
                  </span>
                </li>
                <li className="flex gap-2.5">
                  <span
                    aria-hidden="true"
                    className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-[var(--gold)] text-xs font-bold"
                    style={{ color: "var(--gold-bright)" }}
                  >
                    4
                  </span>
                  <span className="min-w-0 flex-1">
                    Verify hone ke baad tumhari personal key WhatsApp par bhej di jayegi.
                  </span>
                </li>
              </ol>
            </section>
            <p className="mt-4 text-center text-xs leading-relaxed text-[var(--dim)]">
              Signal ke liye personal key chahiye — upar wale steps poore karo, phir key se bot kholo.
            </p>
          </div>
        </main>
      </div>
    );
  }

  // Settings screen — gear button se khulti hai. Aam cheezein (awaz, lock)
  // sab ko dikhti hain; "Admin Panel — Keys" SIRF admin ko.
  if (settingsOpen) {
    return (
      <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
        <SafeAreaTopScrim backgroundColor="var(--bg)" />
        <main className="mx-auto w-full max-w-xl px-4 pb-10">
          <div className="relative pt-6">
            <Logo compact />
            <button
              onClick={() => setSettingsOpen(false)}
              aria-label="Settings band karo"
              className="absolute right-0 top-6 flex h-11 w-11 items-center justify-center rounded-full border border-[var(--gold-dim)] bg-[var(--surface-2)] text-xl"
              style={{ color: "var(--gold-bright)" }}
            >
              ⚙
            </button>
          </div>
          <section aria-label="Settings" className="gold-card mt-5 rounded-[var(--radius)] bg-[var(--surface)] p-5">
            <h1 className="font-display text-center text-2xl font-bold" style={{ color: "var(--gold-bright)" }}>
              SETTINGS
            </h1>
            <div className="mt-5 space-y-3">
              <div className="flex items-center justify-between gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface-2)] px-4 py-3">
                <div>
                  <p className="font-display text-base font-bold">Signal ki awaz</p>
                  <p className="text-xs text-[var(--dim)]">Naya signal aane par beep bajegi.</p>
                </div>
                <button
                  onClick={() => setSound((v) => !v)}
                  aria-pressed={sound}
                  aria-label="Signal ki awaz on ya off karo"
                  className="shrink-0 rounded-full border border-[var(--gold-dim)] px-3.5 text-sm font-semibold"
                  style={{ color: sound ? "var(--gold-bright)" : "var(--dim)" }}
                >
                  {sound ? "🔔 Awaz ON" : "🔕 Awaz OFF"}
                </button>
              </div>
              <button
                onClick={lock}
                className="w-full rounded-xl border border-[var(--gold-dim)] py-3 text-sm font-semibold text-[var(--dim)]"
              >
                Lock karo
              </button>
              <button
                onClick={() => setSettingsOpen(false)}
                className="font-display w-full rounded-xl bg-[var(--accent)] py-3.5 text-base font-bold text-[var(--on-accent)]"
              >
                ← Bot par wapas
              </button>
            </div>
          </section>
          {role === "admin" && <AdminPanel adminKey={accessKey} />}
        </main>
      </div>
    );
  }

  const PANELS: { id: PanelMode; name: string; sub: string }[] = [
    { id: "binary", name: "BINARY", sub: "1m–30m" },
    { id: "forex", name: "FOREX", sub: "1m–4H" },
    { id: "news", name: "NEWS", sub: "calendar" },
    { id: "otc", name: "OTC", sub: "1m–30m" },
  ];
  const chartData = data && data.candles.length > 0 ? data : null;
  const chartDir = chartData?.status === "confirmed" ? chartData.signal.direction : null;
  const chartColor = chartData?.status === "pre_alert" ? "var(--wait)" : chartDir ? dirColorOf(chartDir) : "var(--dim)";
  const chartEntryMs = msOf(chartData?.entryAt);
  const planLevels =
    chartData && dataMode === "forex" && chartData.status === "confirmed" && chartData.forexPlan
      ? [
          { label: "ENTRY", price: chartData.forexPlan.entry, color: "var(--gold-bright)" },
          { label: "SL", price: chartData.forexPlan.stopLoss, color: "var(--sell)" },
          ...(chartData.forexPlan.tp1 != null ? [{ label: "TP1", price: chartData.forexPlan.tp1, color: "var(--buy)" }] : []),
          ...(chartData.forexPlan.tp2 != null ? [{ label: "TP2", price: chartData.forexPlan.tp2, color: "var(--buy)" }] : []),
        ]
      : [];

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <main className="mx-auto w-full max-w-xl px-3 pb-8 sm:px-4">
        <div className="relative pt-4">
          <Logo compact />
          <button
            onClick={() => setSettingsOpen(true)}
            aria-label="Settings kholo"
            className="absolute right-0 top-4 flex h-11 w-11 items-center justify-center rounded-full border border-[var(--gold-dim)] bg-[var(--surface-2)] text-xl"
            style={{ color: "var(--gold-bright)" }}
          >
            ⚙
          </button>
        </div>

        {/* Panel switcher — chaaron ek hi line mein, 360px par bhi saaf */}
        <nav className="mt-3 grid grid-cols-4 gap-1.5" aria-label="Panel select karo">
          {PANELS.map((p) => {
            const on = mode === p.id;
            return (
              <button
                key={p.id}
                onClick={() => setMode(p.id)}
                aria-pressed={on}
                className="min-w-0 rounded-xl border-2 px-1 py-2.5 text-center"
                style={{
                  borderColor: on ? "var(--gold)" : "var(--border)",
                  background: on ? "var(--surface-2)" : "var(--surface)",
                  boxShadow: on ? "0 0 0 1px rgba(245,197,24,0.28)" : undefined,
                }}
              >
                <span className="font-display block truncate text-[15px] font-bold leading-tight" style={{ color: on ? "var(--gold-bright)" : "var(--text)" }}>
                  {p.name}
                </span>
                <span className="block truncate font-mono text-[10px] text-[var(--dim)]">{p.sub}</span>
              </button>
            );
          })}
        </nav>

        {mode === "news" ? (
          <NewsPanel accessKey={accessKey} deviceId={deviceId} demoData={demo?.news ?? null} />
        ) : mode === "otc" ? (
          <OtcPanel accessKey={accessKey} deviceId={deviceId} />
        ) : (
          <>
            <section aria-label="Pair aur timeframe" className="gold-card mt-3 rounded-[var(--radius)] bg-[var(--surface)] p-4">
              <div className="relative">
                <label htmlFor="pair-select" className="gold-label text-sm">
                  Pair {isForex ? "" : "(Live)"}
                </label>
                <select
                  id="pair-select"
                  value={symbol}
                  onChange={(e) => setSymbol(e.target.value as SymbolId)}
                  className="dark-select mt-2 font-mono"
                >
                  {ALL_PAIRS.map((id) => (
                    <option key={id} value={id}>
                      {pairLabel(id)}
                    </option>
                  ))}
                </select>
                <span className="pointer-events-none absolute bottom-3.5 right-4 text-[var(--gold)]" aria-hidden="true">▾</span>
              </div>

              <span className="gold-label mt-3 block text-sm">
                {isForex ? "Timeframe" : "Expiry"}
                <span className="ml-2 font-mono text-[11px] font-medium normal-case tracking-normal text-[var(--dim)]">
                  {expiryLabel(interval).toLowerCase()} ki candle
                </span>
              </span>
              <TimeframePicker
                options={isForex ? ["1m", "5m", "10m", "15m", "30m", "1H", "4H"] : ["1m", "5m", "10m", "15m", "30m"]}
                value={interval}
                onChange={setIntervalSel}
                label={isForex ? "Forex timeframe" : "Binary expiry"}
              />

              <div className="mt-3 grid grid-cols-2 gap-2.5">
                <button
                  onClick={generate}
                  disabled={generating || scan?.running}
                  className="font-display rounded-xl bg-[var(--accent)] px-2 py-3.5 text-base font-bold leading-tight text-[var(--on-accent)] disabled:opacity-60"
                >
                  {generating ? "ANALYZING…" : "GENERATE SIGNAL"}
                </button>
                <button
                  onClick={() => void runScan()}
                  disabled={generating || scan?.running}
                  className="font-display rounded-xl border-2 border-[var(--gold)] bg-[var(--surface-2)] px-2 py-3.5 text-base font-bold leading-tight disabled:opacity-60"
                  style={{ color: "var(--gold-bright)" }}
                >
                  {scan?.running ? `SCAN ${scan.done}/${scan.total}` : "SB PAIRS SCAN"}
                </button>
              </div>
              {selectionChanged && (
                <p className="mt-2 text-center text-sm" style={{ color: "var(--wait)" }}>
                  Selection badal gayi hai — GENERATE SIGNAL dabao.
                </p>
              )}
              {scan?.running && (
                <div className="mt-3 h-2 overflow-hidden rounded-full bg-[var(--border)]" role="status" aria-label={`${scan.done} of ${scan.total} pairs`}>
                  <div className="h-full rounded-full bg-[var(--accent)] transition-all duration-300" style={{ width: `${(scan.done / scan.total) * 100}%` }} />
                </div>
              )}
            </section>

            {!data && <TradingViewChart symbol={symbol} interval={interval} />}

            {active && !generating && !selectionChanged && !data && !demo && (
              <div className="gold-card mt-3 rounded-[var(--radius)] bg-[var(--surface)] p-6 text-center" role="alert">
                <p className="font-display text-lg font-bold">Data load nahi hua</p>
                <p className="mx-auto mt-1 max-w-md text-sm leading-relaxed text-[var(--dim)]">
                  {resp && !resp.ok ? resp.error : query.error instanceof Error ? query.error.message : "Internet ya server ka masla hai."}
                </p>
                <button onClick={generate} className="font-display mt-4 rounded-xl bg-[var(--accent)] px-5 py-3 font-bold text-[var(--on-accent)]">
                  DOBARA TRY KARO
                </button>
              </div>
            )}

            {data && (
              <div ref={signalRef} className="scroll-mt-3">
                {confirmForThis?.cancelled ? (
                  <CancelledCard data={data} note={confirmForThis.note} mode={dataMode} />
                ) : dataMode === "binary" && data.tier === "kamzor" && (data.status === "pre_alert" || data.status === "confirmed") ? (
                  <KamzorCard data={data} better={better} onOpen={openScanPair} was={wasPre} />
                ) : data.status === "pre_alert" ? (
                  <PreAlertCard
                    data={data}
                    now={nowTick}
                    phase={confirmForThis?.phase === "done" ? "waiting" : (confirmForThis?.phase ?? "waiting")}
                    error={confirmForThis?.error ?? null}
                    onManualConfirm={() => void doConfirm()}
                  />
                ) : data.status === "cancelled" ? (
                  <CancelledCard data={data} note={null} mode={dataMode} />
                ) : data.status === "news_blackout" ? (
                  <NewsBlackoutCard data={data} mode={dataMode} now={nowTick} better={better} onOpen={openScanPair} />
                ) : data.status === "no_trade" ? (
                  <NoTradeCard data={data} mode={dataMode} now={nowTick} better={better} onOpen={openScanPair} />
                ) : dataMode === "forex" ? (
                  <ForexTicket data={data} now={nowTick} />
                ) : (
                  <BinaryConfirmed data={data} now={nowTick} wasPreAlert={confirmForThis?.phase === "done"} was={wasPre} />
                )}

                <TradingViewChart symbol={data.symbol} interval={data.interval} hasOwnChart={Boolean(chartData)} />

                {chartData && (
                  <section aria-label="Chart" className="gold-card mt-3 rounded-[var(--radius)] bg-[var(--surface)] p-3">
                    <h2 className="font-display px-1 text-base font-bold">
                      Chart{" "}
                      <span className="font-mono text-xs font-medium text-[var(--dim)]">
                        {pairLabel(chartData.symbol)} · {chartData.chartInterval}
                        {planLevels.length > 0 ? " · entry, SL aur targets" : dataMode === "binary" && chartData.tier !== "kamzor" && (chartData.status === "confirmed" || chartData.status === "pre_alert") ? " · ★ trade wali candle" : ""}
                      </span>
                    </h2>
                    <p className="px-1 pb-1 font-mono text-[11px] text-[var(--dim)]">
                      {chartData.stale ? "PURANA DATA" : "LIVE"} · candles {chartData.source} se
                    </p>
                    <Chart
                      candles={chartData.candles}
                      emaFast={chartData.emaFast}
                      emaSlow={chartData.emaSlow}
                      supports={chartData.supports}
                      resistances={chartData.resistances}
                      zones={chartData.zones}
                      livePrice={chartData.livePrice}
                      hasForming={chartData.hasForming}
                      decimals={chartData.priceDecimals}
                      entryTimeMs={Number.isFinite(chartEntryMs) ? chartEntryMs : 0}
                      dirColor={chartColor}
                      entryPending={
                        dataMode === "binary" &&
                        Number.isFinite(chartEntryMs) &&
                        !chartData.candles.some((c) => c.t === chartEntryMs) &&
                        chartEntryMs > (chartData.candles[chartData.candles.length - 1]?.t ?? 0)
                      }
                      showTrade={dataMode === "binary" && chartData.tier !== "kamzor" && (chartData.status === "confirmed" || chartData.status === "pre_alert")}
                      planLevels={planLevels}
                    />
                  </section>
                )}
                <SignalDetails data={data} mode={dataMode} />
              </div>
            )}

            {scan && !scan.running && scan.mode === signalMode && (
              <ScanList
                mode={scan.mode}
                interval={scan.interval}
                rows={scan.rows}
                errors={scan.errors}
                total={scan.total}
                now={nowTick}
                onOpen={openScanPair}
              />
            )}
          </>
        )}

        <p className="mt-5 text-center text-[11px] leading-relaxed text-[var(--dim)]">
          Trading mein risk hai — ek trade par balance ka 1–2% se zyada na lagao.
        </p>
      </main>
    </div>
  );
}
