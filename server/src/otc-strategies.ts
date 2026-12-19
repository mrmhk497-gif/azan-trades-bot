// GitHub ke OTC tareeqay, code mein tayyar — data milte hi test honay ke liye.
//
// Pehle saaf baat: in mein se koi bhi tareeqa abhi asal Quotex OTC candles par
// test NAHI hua, kyunke asal candles hamare paas hain hi nahi. 19 Dec 2026 ki
// sweep (ml/otc-patterns.md) mein 105 repos samnay aaye, 31 parhay gaye, aur
// un ke tareeqay asal market par out-of-sample naapay gaye, saath mein Pocket
// Option ke sirf 254 asal OTC candles ke chhotay sample par bhi. Wo sample
// itna chhota tha ke us se koi number sabit nahi hota. Is liye yahan koi
// percentage nahi likha gaya aur panel par bhi koi percentage nahi jaana
// chahiye jab tak backtestOtcStrategies asal candles par na chal jaye.
//
// Baray daawon ki haqeeqat bhi usi sweep mein mili thi, aur ye yaad rakhnay
// wali hai:
//   - cbtradersbd/quotex-otc-signal-engine 90%+ kehta hai, lekin us ka signal
//     function hardcoded "PUT (DOWN)", "91%" wapas karta hai.
//   - usmanch96/QxbrokerFutures 90.57% kehta hai, repo mein code hai hi nahi,
//     aur apnay text mein kehta hai ke hisab MTG1 hai, yani ek martingale
//     recovery samet.
//   - khokan4466/quotex-signal-bot ka "OTC" data Yahoo ki qeematon par random
//     noise hai, aur confidence taqreeban hamesha 95 chapta hai.
//   - Denys1D77/pocketsignal1d-bot ke function ka naam hi send_fake_signals hai.
// Martingale ka hisab ham ne khud naapa tha: ek trade par 50.3%, ek recovery
// ke saath 75.9%, do ke saath 88.5% — aur paisa har qadam par zyada bura.
// Is liye neeche ka backtest hamesha EK trade, koi recovery nahi, ties alag.
//
// Jo tareeqay asal mein kuch thay, wo yahan hain, har ek ke saath us ka repo.
// Kisi ka code copy nahi kiya gaya; rule parh kar apnay code mein likha hai.

import type { CandleBar } from "./otc-feed";

export type OtcDirection = "BUY" | "SELL";
export type OtcSignal = { direction: OtcDirection; reason: string };

export type OtcStrategy = {
  id: string;
  name: string;
  /** Kahan se aaya, taake baad mein koi poochay to jawab maujood ho. */
  source: string;
  family: "fade" | "pattern" | "trend" | "colour";
  minCandles: number;
  /** Sirf band candles do. Aakhri band candle par faisla, entry agli par. */
  run: (closed: CandleBar[]) => OtcSignal | null;
};

// ---------------------------------------------------------------------------
// Chhotay helpers
// ---------------------------------------------------------------------------

const last = (c: CandleBar[]) => c[c.length - 1] as CandleBar;
const green = (c: CandleBar) => c.c > c.o;
const red = (c: CandleBar) => c.c < c.o;
const body = (c: CandleBar) => Math.abs(c.c - c.o);
const range = (c: CandleBar) => c.h - c.l;
const opp = (d: OtcDirection): OtcDirection => (d === "BUY" ? "SELL" : "BUY");

function median(values: number[]): number {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? (s[mid] as number) : ((s[mid - 1] as number) + (s[mid] as number)) / 2;
}

function ema(values: number[], len: number): number | null {
  if (values.length < len) return null;
  const k = 2 / (len + 1);
  let v = values.slice(0, len).reduce((s, x) => s + x, 0) / len;
  for (let i = len; i < values.length; i++) v = (values[i] as number) * k + v * (1 - k);
  return v;
}

function rsi(closes: number[], len = 14): number | null {
  if (closes.length <= len) return null;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= len; i++) {
    const d = (closes[i] as number) - (closes[i - 1] as number);
    if (d > 0) gain += d;
    else loss -= d;
  }
  let avgGain = gain / len;
  let avgLoss = loss / len;
  for (let i = len + 1; i < closes.length; i++) {
    const d = (closes[i] as number) - (closes[i - 1] as number);
    avgGain = (avgGain * (len - 1) + Math.max(d, 0)) / len;
    avgLoss = (avgLoss * (len - 1) + Math.max(-d, 0)) / len;
  }
  return avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
}

function bollinger(closes: number[], len = 20, mult = 2): { mid: number; upper: number; lower: number } | null {
  if (closes.length < len) return null;
  const window = closes.slice(-len);
  const mid = window.reduce((s, x) => s + x, 0) / len;
  const sd = Math.sqrt(window.reduce((s, x) => s + (x - mid) ** 2, 0) / len);
  return { mid, upper: mid + mult * sd, lower: mid - mult * sd };
}

function stochastic(candles: CandleBar[], len = 14): number | null {
  if (candles.length < len) return null;
  const w = candles.slice(-len);
  const hi = Math.max(...w.map((c) => c.h));
  const lo = Math.min(...w.map((c) => c.l));
  return hi === lo ? 50 : ((last(candles).c - lo) / (hi - lo)) * 100;
}

// ---------------------------------------------------------------------------
// Tareeqay
// ---------------------------------------------------------------------------

export const OTC_STRATEGIES: readonly OtcStrategy[] = [
  {
    id: "bollinger_rsi_fade",
    name: "Bollinger + RSI mean-reversion",
    source: "feherszini89/Pocket-Option-AI-Trading-Bot — asal market par sab se mazboot akela rule yehi nikla tha",
    family: "fade",
    minCandles: 25,
    run: (c) => {
      const closes = c.map((x) => x.c);
      const bb = bollinger(closes);
      const r = rsi(closes);
      if (!bb || r === null) return null;
      const close = last(c).c;
      if (close < bb.lower && r < 32) return { direction: "BUY", reason: `Close neechay walay Bollinger band se bahar hai aur RSI ${r.toFixed(0)} par hai — qeemat khinch chuki hai` };
      if (close > bb.upper && r > 68) return { direction: "SELL", reason: `Close upar walay Bollinger band se bahar hai aur RSI ${r.toFixed(0)} par hai — qeemat khinch chuki hai` };
      return null;
    },
  },
  {
    id: "big_candle_fade",
    name: "Bari candle ka fade",
    source: "Exhaustion family, hamaray apnay live engine se milta julta",
    family: "fade",
    minCandles: 21,
    run: (c) => {
      const cd = last(c);
      const typical = median(c.slice(-21, -1).map(range));
      if (!typical || body(cd) < typical * 1.3) return null;
      return {
        direction: green(cd) ? "SELL" : "BUY",
        reason: `Aakhri candle ki body aam range se ${(body(cd) / typical).toFixed(1)} guna hai — ek hi candle mein bohat ${green(cd) ? "charh" : "gir"} gaya`,
      };
    },
  },
  {
    id: "streak_reversal_3",
    name: "3+ streak reversal",
    source: "Har jagah milta hai",
    family: "colour",
    minCandles: 5,
    run: (c) => streak(c, 3),
  },
  {
    id: "streak_reversal_4",
    name: "4+ streak reversal",
    source: "Usi ka sakht version",
    family: "colour",
    minCandles: 6,
    run: (c) => streak(c, 4),
  },
  {
    id: "rsi_30_70",
    name: "RSI 30/70 bounce",
    source: "Amirzamani1l/OTC aur bohat se aur",
    family: "fade",
    minCandles: 20,
    run: (c) => {
      const r = rsi(c.map((x) => x.c));
      if (r === null) return null;
      if (r < 30) return { direction: "BUY", reason: `RSI ${r.toFixed(0)} — oversold` };
      if (r > 70) return { direction: "SELL", reason: `RSI ${r.toFixed(0)} — overbought` };
      return null;
    },
  },
  {
    id: "mhi_minority",
    name: "MHI minority",
    source: "iago-silva/bot-iqoption-mhi, CarlosGatti/bot-python-iq-option (MIT). Asal market par sikka uchhalna nikla tha, lekin members naam jaantay hain is liye test mein rakha hai",
    family: "colour",
    minCandles: 4,
    run: (c) => mhi(c, true),
  },
  {
    id: "mhi_majority",
    name: "MHI majority",
    source: "CarlosGatti ka doosra option",
    family: "colour",
    minCandles: 4,
    run: (c) => mhi(c, false),
  },
  {
    id: "engulfing",
    name: "Engulfing follow",
    source: "sylhetyhackvenger/TradeBOT (MIT), imshu300/iq-option-otc-scanner-v2",
    family: "pattern",
    minCandles: 3,
    run: (c) => {
      const cd = last(c);
      const prev = c[c.length - 2] as CandleBar;
      if (green(cd) && red(prev) && cd.o <= prev.c && cd.c >= prev.o) return { direction: "BUY", reason: "Bullish engulfing — aakhri candle ne pichli ko poora nigal liya" };
      if (red(cd) && green(prev) && cd.o >= prev.c && cd.c <= prev.o) return { direction: "SELL", reason: "Bearish engulfing — aakhri candle ne pichli ko poora nigal liya" };
      return null;
    },
  },
  {
    id: "rejection_wick_level",
    name: "Rejection wick level par",
    source: "OTC reversal-zone tareeqon ki family (S/R + lambi wick), hamaray live engine mein bhi hai",
    family: "pattern",
    minCandles: 21,
    run: (c) => {
      const cd = last(c);
      const r = range(cd);
      if (!r) return null;
      const before = c.slice(-21, -1);
      const hi = Math.max(...before.map((x) => x.h));
      const lo = Math.min(...before.map((x) => x.l));
      const upperWick = cd.h - Math.max(cd.o, cd.c);
      const lowerWick = Math.min(cd.o, cd.c) - cd.l;
      if (upperWick >= r * 0.6 && cd.h >= hi) return { direction: "SELL", reason: "20 candles ki bulandi par lambi upar wick — upar se rejection" };
      if (lowerWick >= r * 0.6 && cd.l <= lo) return { direction: "BUY", reason: "20 candles ki pasti par lambi neeche wick — neeche se rejection" };
      return null;
    },
  },
  {
    id: "liquidity_sweep",
    name: "Liquidity sweep reversal",
    source: "richmelody15/catalyst-signals",
    family: "pattern",
    minCandles: 17,
    run: (c) => {
      const cd = last(c);
      const before = c.slice(-16, -1);
      const hi = Math.max(...before.map((x) => x.h));
      const lo = Math.min(...before.map((x) => x.l));
      if (cd.h > hi && cd.c < hi) return { direction: "SELL", reason: "Pichli bulandi ke upar wick gayi lekin close andar wapas — sweep aur fail" };
      if (cd.l < lo && cd.c > lo) return { direction: "BUY", reason: "Pichli pasti ke neeche wick gayi lekin close andar wapas — sweep aur fail" };
      return null;
    },
  },
  {
    id: "doji_after_run",
    name: "Run ke baad doji",
    source: "Pattern-vote family (TradeBOT)",
    family: "pattern",
    minCandles: 6,
    run: (c) => {
      const cd = last(c);
      if (!range(cd) || body(cd) > range(cd) * 0.15) return null;
      const run = c.slice(-4, -1);
      if (run.every(green)) return { direction: "SELL", reason: "Teen green ke baad doji — zor ruk gaya" };
      if (run.every(red)) return { direction: "BUY", reason: "Teen red ke baad doji — zor ruk gaya" };
      return null;
    },
  },
  {
    id: "stochastic_extreme",
    name: "Stochastic extreme",
    source: "Alpha-style OTC bots ki aam strategy list (Stochastic / StochRSI)",
    family: "fade",
    minCandles: 16,
    run: (c) => {
      const s = stochastic(c);
      if (s === null) return null;
      if (s < 15) return { direction: "BUY", reason: `Stochastic ${s.toFixed(0)} — range ke bilkul neeche` };
      if (s > 85) return { direction: "SELL", reason: `Stochastic ${s.toFixed(0)} — range ke bilkul upar` };
      return null;
    },
  },
  {
    id: "ema_trend",
    name: "EMA 9/20 trend follow",
    source: "ADMusab12/OTC-Signal-Engine (MIT), MTF-TradingSystem. Asal market par candle scale par trend-follow har shakal mein haara tha, is liye ye test ke liye hai, panel ke wazan ke liye nahi",
    family: "trend",
    minCandles: 30,
    run: (c) => {
      const closes = c.map((x) => x.c);
      const fast = ema(closes, 9);
      const slow = ema(closes, 20);
      const r = rsi(closes);
      if (fast === null || slow === null || r === null) return null;
      if (fast > slow && r > 55) return { direction: "BUY", reason: "EMA9 EMA20 ke upar hai aur RSI bhi upar ki taraf" };
      if (fast < slow && r < 45) return { direction: "SELL", reason: "EMA9 EMA20 ke neeche hai aur RSI bhi neeche ki taraf" };
      return null;
    },
  },
];

function streak(c: CandleBar[], need: number): OtcSignal | null {
  const cd = last(c);
  if (cd.c === cd.o) return null;
  let n = 1;
  for (let i = c.length - 2; i >= 0; i--) {
    const x = c[i] as CandleBar;
    if (green(x) !== green(cd) || x.c === x.o) break;
    n++;
  }
  if (n < need) return null;
  return {
    direction: green(cd) ? "SELL" : "BUY",
    reason: `${n} candles lagatar ${green(cd) ? "green" : "red"} — streak lambi ho gayi hai`,
  };
}

function mhi(c: CandleBar[], minority: boolean): OtcSignal | null {
  const three = c.slice(-3);
  if (three.length < 3 || three.some((x) => x.c === x.o)) return null;
  const greens = three.filter(green).length;
  const majority: OtcDirection = greens >= 2 ? "BUY" : "SELL";
  return {
    direction: minority ? opp(majority) : majority,
    reason: `Aakhri teen mein ${greens} green — MHI ${minority ? "minority" : "majority"}`,
  };
}

/**
 * Catalogacao (CarlosGatti, MIT): har pair aur waqt ke slot ke liye pichlay
 * dinon mein green ka hissa. Ye yahan sirf hisab ki shakal mein hai, strategy
 * ki shakal mein nahi, kyunke Quotex ki live window 360 bars hai aur is rule
 * ko dinon ka data chahiye. Asal market par ye jaal nikla tha: jo slot training
 * mein 70% green thay, mustaqbil mein 50.5% rahay. "Catalogued OTC hours 90%"
 * bechnay walay yehi selection effect bechtay hain.
 */
export function catalogacaoSlots(candles: CandleBar[]): Map<string, { n: number; greenShare: number }> {
  const slots = new Map<string, { n: number; greens: number }>();
  for (const c of candles) {
    if (c.c === c.o) continue;
    const d = new Date(c.t);
    const key = `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
    const slot = slots.get(key) ?? { n: 0, greens: 0 };
    slot.n++;
    if (green(c)) slot.greens++;
    slots.set(key, slot);
  }
  return new Map([...slots].map(([k, v]) => [k, { n: v.n, greenShare: v.n ? v.greens / v.n : 0 }]));
}

// ---------------------------------------------------------------------------
// Backtest — data aatay hi yehi chalega
// ---------------------------------------------------------------------------

export type OtcStrategyResult = {
  id: string;
  name: string;
  family: OtcStrategy["family"];
  trades: number;
  wins: number;
  losses: number;
  ties: number;
  /** Ties bahar. trades kam hon to is number ka koi matlab nahi. */
  winPct: number | null;
  /** Is payout par barabar honay ke liye kitna chahiye. */
  breakevenPct: number | null;
  /** Itnay trades hain ke number par kuch kaha ja sakay? */
  enoughSample: boolean;
};

/**
 * Walk-forward, ek trade, koi martingale nahi. Entry agli candle ke open par,
 * jeet tab jab close us open se aagay ho. Jahan candles ke darmiyan khaali
 * jagah ho wo trade chhor diya jata hai, kyunke wo agli candle asal mein agli
 * hai hi nahi.
 *
 * 200 se kam trades par enoughSample false rehta hai. 360 bars ki ek window
 * se zyada tar tareeqon ke itnay trades banay gay bhi nahi, is liye asal test
 * ke liye ya to kai din candles jama karni hongi ya API Build ki history
 * chahiye hogi. Ye baat panel par chhupani nahi chahiye.
 */
export function backtestOtcStrategies(
  candles: CandleBar[],
  intervalSec: number,
  payout: number | null = null,
  strategies: readonly OtcStrategy[] = OTC_STRATEGIES,
): OtcStrategyResult[] {
  const breakevenPct = payout && payout > 0 ? (100 / (100 + payout)) * 100 : null;
  return strategies.map((s) => {
    let wins = 0;
    let losses = 0;
    let ties = 0;
    for (let i = s.minCandles - 1; i < candles.length - 1; i++) {
      const current = candles[i] as CandleBar;
      const next = candles[i + 1] as CandleBar;
      if (next.t !== current.t + intervalSec * 1000) continue;
      const signal = s.run(candles.slice(0, i + 1));
      if (!signal) continue;
      if (next.c === next.o) ties++;
      else if ((next.c > next.o) === (signal.direction === "BUY")) wins++;
      else losses++;
    }
    const trades = wins + losses;
    return {
      id: s.id,
      name: s.name,
      family: s.family,
      trades,
      wins,
      losses,
      ties,
      winPct: trades ? (wins / trades) * 100 : null,
      breakevenPct,
      enoughSample: trades >= 200,
    };
  });
}

/**
 * Panel ke liye ek mili juli reading. Sirf fade aur pattern family wazan leti
 * hai, kyunke asal market par yehi cheez 50% se upar nikli thi; MHI aur
 * trend-follow ka wazan zero hai. Koi percentage nahi banta — hamaray paas
 * OTC ka naapa hua data nahi hai, aur banaya hua confidence number hi wo cheez
 * hai jis se upar walay repos 95% tak pohnchtay hain.
 */
export function otcFadeReading(closed: CandleBar[]): {
  direction: OtcDirection | null;
  strength: "Kamzor" | "Theek" | "Mazboot" | null;
  fired: { id: string; name: string; direction: OtcDirection; weight: number; reason: string }[];
  upScore: number;
  downScore: number;
} {
  const weights: Record<string, number> = {
    bollinger_rsi_fade: 3,
    big_candle_fade: 2.5,
    rejection_wick_level: 2.5,
    liquidity_sweep: 2,
    streak_reversal_4: 2,
    rsi_30_70: 1.5,
    engulfing: 1.5,
    doji_after_run: 1.5,
    stochastic_extreme: 1,
    streak_reversal_3: 1,
  };
  let fired: { id: string; name: string; direction: OtcDirection; weight: number; reason: string }[] = [];
  for (const s of OTC_STRATEGIES) {
    const weight = weights[s.id];
    if (!weight || closed.length < s.minCandles) continue;
    const signal = s.run(closed);
    if (signal) fired.push({ id: s.id, name: s.name, direction: signal.direction, weight, reason: signal.reason });
  }
  // 4+ streak aayi ho to 3+ wali dobara na ginain, warna ek hi baat do dafa.
  if (fired.some((f) => f.id === "streak_reversal_4")) fired = fired.filter((f) => f.id !== "streak_reversal_3");
  const upScore = fired.filter((f) => f.direction === "BUY").reduce((s, f) => s + f.weight, 0);
  const downScore = fired.filter((f) => f.direction === "SELL").reduce((s, f) => s + f.weight, 0);
  const gap = Math.abs(upScore - downScore);
  if (!fired.length || gap < 2) return { direction: null, strength: null, fired, upScore, downScore };
  return {
    direction: upScore > downScore ? "BUY" : "SELL",
    strength: gap >= 5 ? "Mazboot" : gap >= 3 ? "Theek" : "Kamzor",
    fired,
    upScore,
    downScore,
  };
}
