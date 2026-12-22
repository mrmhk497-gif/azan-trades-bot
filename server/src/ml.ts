// Binary direction + darja (MAZBOOT / THEEK / KAMZOR), paanch timeframes.
// 19 Dec 2026 ki integration: ml/REPORT.md, ml/TIMEFRAMES-REPORT.md aur
// no-trade-diagnosis/REPORT.md teeno yahan milti hain.
//
// Purani shakal mein gate band ho ya model setup kaat de to jawab NO TRADE
// tha, aur naap ne dikhaya ke aam weekday par bhi ek pair par GENERATE
// 5m par 83.6% aur 1m par 89.2% mauqon par wohi khaali screen deta tha.
// Gate sirf 7.6% candles par khulta hai — wo design ki ghalti nahi thi,
// ghalti ye thi ke baqi candles par bot ke paas kuch tha hi nahi.
//
// Nayi shakal ka usool ek hai: bot hamesha direction deta hai, aur kabhi
// darja nahi chhupata. Darjon ke darmiyan farq asal aur bara hai, aur har
// darja us cheez se banta hai jo data mein waqai farq dalti hai — pehle
// asset, phir gate, phir score:
//
//   5m        MAZBOOT  crypto gate setup, candidate score >= 0.55
//             THEEK    koi bhi setup score >= 0.52, ya crypto setup ya
//                      crypto qareebi setup (2+ points, ek taraf)
//   1m/10m/   MAZBOOT  crypto gate setup jis se direction model raazi ho
//   30m       THEEK    koi bhi agreed setup, ya crypto setup/qareebi
//   15m       MAZBOOT hai hi nahi (neeche wajah); THEEK wohi 1m wali hadd
//   sab par   KAMZOR   baqi sab jis ka data aaya hai
//
// Forex kahin MAZBOOT nahi banta, aur ye jaan boojh kar hai. 5m par forex
// ka sab se uncha score band 52.1% jeeta tha, apne hi neeche walay band se
// kam — 0.55 ki hadd asal mein crypto chun rahi thi. Member ko ye ek jumlay
// mein samjhaya ja sakta hai, aur UI kehti bhi hai.
//
// 15m par mazboot ka lafz is liye nahi hai ke wahan wo sach nahi hai: 15m
// ka candidate model setups ko tarteeb denay mein sikka nikla (AUC 0.4999)
// aur 0.55+ wala hissa 53.3% raha, aam signal 53.8% se neeche.
//
// Direction ki tartib: gate setup ho to gate ki direction, warna qareebi
// setup ka fade, warna direction model akela. Aakhri wala sikka ke qareeb
// hai (5m par 50.6%, score uncha ho tab bhi 51.0%), is liye wo hamesha
// KAMZOR hai aur UI usay hara rang ya entry countdown nahi deti. Model ka
// raw score kabhi screen par % ban kar nahi jata — 0.58 score ne forex par
// 52% diya tha, wo jeet ka imkaan hai hi nahi. Screen par darja aur us
// darjay ka naapa hua Win% jata hai.
//
// Gate: 1m par sirf exhaustion (1m candidate model saaf ranking nahi karta
// tha), baqi chaaron par poora candidateDirection — exhaustion ya
// Bollinger+RSI mean-reversion, wohi jo walk-forward ne test kiya tha.
//
// Bandishen test ki gayi configuration ka hissa hain, sajawat nahi. Models
// EUR/USD par kabhi train nahi hue (Yahoo usay gol karta hai aur pehla model
// wahi rounding bounce seekh gaya tha; 30m par bhi har nawein candle tie
// hai), na 1m ki kharab feed par, na 21:00 UTC ke baad walay forex par.
// Rollover wali bandish trade honay wali candle par bhi lagti hai, sirf
// signal candle par nahi: 30m par 20:30 ka signal warna seedha 21:00 ki
// rollover candle trade karta. In par direction banana ghalat hoga, is liye
// ye "excluded" lautatay hain aur caller wajah ke saath rukawat dikhata hai
// — NO TRADE ka khaali label nahi.

import { computeFeatures } from "../../ml/features.js";
import {
  candidateDirection,
  dxyValues,
  exhaustionDirection,
  exhaustionPoints,
  predictFeatures,
} from "../../ml/inference.js";
import model1m from "../../ml/model_1m.json";
import model5m from "../../ml/model_5m.json";
import model5mCandidate from "../../ml/model_5m_candidate.json";
import model10m from "../../ml/model_10m.json";
import model15m from "../../ml/model_15m.json";
import model30m from "../../ml/model_30m.json";

export type MlCandle = { t: number; o: number; h: number; l: number; c: number; v: number };

export const BINARY_INTERVALS = ["1m", "5m", "10m", "15m", "30m"] as const;
export type BinaryInterval = (typeof BINARY_INTERVALS)[number];

export type Tier = "mazboot" | "theek" | "kamzor";

/**
 * Darjon ki haddein aur un ke naape hue numbers, ek hi jagah. Threshold
 * badlay to number saath badalna hoga, warna screen us test ka number
 * dikhayegi jo chal hi nahi raha.
 *
 * Win% ties ke baghair hai, `n` non-tie candles hain, aur sab
 * out-of-sample hai — model ne ye candles pehle kabhi nahi dekhi theen.
 * 1m/5m: no-trade-diagnosis/bands_tiers.json (1m sirf 3 din, 5m 28 din).
 * 10m/15m/30m: ml/results/tiers_10_15_30.json, wohi tareeqa, 42 din aur
 * 6 haftawaar folds par. Teeno jagah news blackout bahar hai, kyunke live
 * bot un candles par direction deta hi nahi.
 *
 * KAMZOR ka number har jagah 50-51% hai. 85% payout par breakeven 54.1%
 * hai, yani KAMZOR par trade lena har trade par nuqsan hai — UI ka rang,
 * lafz aur countdown ka na hona hi asal hifazat hai.
 */
export const TIERS: Record<BinaryInterval, {
  /** Test ka arsa, member ki zuban mein. */
  scope: string;
  stats: Record<Tier, { winPct: number; n: number } | null>;
}> = {
  "1m": {
    scope: "sirf 3 din ka test (16–18 Dec 2026), is % ko waada na samjho",
    stats: {
      mazboot: { winPct: 58.07, n: 694 },
      theek: { winPct: 52.67, n: 3114 },
      kamzor: { winPct: 50.34, n: 57582 },
    },
  },
  "5m": {
    scope: "42 din ka walk-forward test (7 Nov–19 Dec 2026, 6 haftay) — darjay ke filters isi data par chune gaye thay, asal number is se kam ho sakta hai",
    stats: {
      mazboot: { winPct: 60.89, n: 1460 },
      theek: { winPct: 54.66, n: 3648 },
      kamzor: { winPct: 50.63, n: 151807 },
    },
  },
  "10m": {
    scope: "42 din ka out-of-sample test (7 Nov–18 Dec 2026)",
    stats: {
      mazboot: { winPct: 58.83, n: 1093 },
      theek: { winPct: 52.69, n: 5823 },
      kamzor: { winPct: 50.33, n: 71155 },
    },
  },
  "15m": {
    // MAZBOOT jaan boojh kar null hai. 15m ka model setups ko tarteeb nahi
    // de pata, to us par mazboot kehna wahi ghalti hogi jo purana label
    // forex par kar raha tha.
    scope: "42 din ka out-of-sample test (7 Nov–18 Dec 2026) — is timeframe par mazboot darja hai hi nahi, kyunke model yahan setups ko tarteeb nahi de pata",
    stats: {
      mazboot: null,
      theek: { winPct: 53.11, n: 4848 },
      kamzor: { winPct: 50.83, n: 47697 },
    },
  },
  "30m": {
    scope: "42 din ka out-of-sample test (7 Nov–18 Dec 2026), sample chhota hai",
    stats: {
      mazboot: { winPct: 56.7, n: 358 },
      theek: { winPct: 52.32, n: 2158 },
      kamzor: { winPct: 50.75, n: 23461 },
    },
  },
};

export type MlAssessment =
  | { status: "excluded"; code: "data_unreliable" | "session_excluded"; reason: string }
  | { status: "unavailable"; reason: string }
  | {
      status: "assessed";
      kind: "candidate" | "near" | "ml_only";
      gate: "exhaustion" | "mean_reversion" | null;
      direction: "BUY" | "SELL";
      tier: Tier;
      /** Us darjay ka naapa hua Win% aur sample — screen par yehi jata hai. */
      tierStats: { winPct: number; n: number; scope: string };
      /** Candidate/agreement score. Andar ka number, kabhi % na dikhao. */
      score: number | null;
      /** Direction model ka max(p, 1-p). Ye bhi andar ka number hai. */
      dirScore: number;
      /** Exhaustion points, ML features se (ATR 14). */
      stretch: number;
      /** Scan ki tartib: darja, phir score, phir stretch, phir ML yaqeen. */
      rank: number;
      /** Rukawat wali haalat (kharab feed, rollover, untrained pair) mein
       * direction phir bhi milti hai lekin KAMZOR, aur wajah yahan aati hai
       * taake screen par saaf warning dikhe. Azan ki hidayat 22 Dec 2026:
       * GENERATE par signal must, grade ke saath. */
      warning: string | null;
    };

const CRYPTO = ["BTC-USD", "ETH-USD", "SOL-USD"];
// Trained pair lists har model ke meta mein hain; ye wo server pairs hain jo
// un mein nahi hain. AUD/USD aur NZD/USD 1m decideBinary mein pehle bhi ruk
// jatay hain, lekin yahan bhi hain taake ye module apne aap mein sahi ho.
// Baray timeframe par EUR/USD ka masla kam hota hai, khatam nahi: 30m par
// bhi 11.7% ties aur wahi 1.21 pip ka grid.
const EXCLUDED: Record<BinaryInterval, string[]> = {
  "1m": ["EUR/USD", "GBP/USD", "AUD/USD", "NZD/USD"],
  "5m": ["EUR/USD"],
  "10m": ["EUR/USD"],
  "15m": ["EUR/USD"],
  "30m": ["EUR/USD"],
};

const DIRECTION_MODELS: Record<BinaryInterval, unknown> = {
  "1m": model1m,
  "5m": model5m,
  "10m": model10m,
  "15m": model15m,
  "30m": model30m,
};

const TIER_VALUE: Record<Tier, number> = { mazboot: 3, theek: 2, kamzor: 1 };

/**
 * Aakhri candle ka faisla — confirmation ke liye band candle, TAYYAR RAHO
 * ke liye chalti hui. Caller tay karta hai, aur kehta bhi hai ke kaun si
 * hai. Data ho to jawab hamesha milta hai; "koi setup nahi" ab KAMZOR hai,
 * khaali screen nahi. Candle times yahan milliseconds hain, ml/ epoch
 * seconds mangta hai.
 *
 * `dxyCandles` sirf 5m direction model ke liye hai (us ki 4 cross-asset
 * features). Na milein to NaN jata hai, jo training mein weekend par tha —
 * chal jata hai, lekin weekday par hamesha NaN dena model ko us haalat mein
 * chalana hota jo us ne dekhi nahi, is liye caller unhein laata hai.
 */
export function assessMl(args: {
  symbol: string;
  interval: BinaryInterval;
  intervalSec: number;
  candles: MlCandle[];
  dxyCandles?: MlCandle[] | null;
}): MlAssessment {
  const { symbol, interval, intervalSec, candles } = args;
  const last = candles[candles.length - 1];
  if (!last) return { status: "unavailable", reason: "Candle nahi mili." };
  const crypto = CRYPTO.includes(symbol);

  // Rukawatein ab direction nahi rokti (Azan, 22 Dec 2026: GENERATE par
  // signal must). In haalaton mein direction KAMZOR darjay par milti hai
  // aur wajah warning mein saaf jaati hai — trade ka mashwara nahi.
  let forceWarning: string | null = null;
  if (EXCLUDED[interval].includes(symbol)) {
    forceWarning =
      symbol === "EUR/USD"
        ? "EUR/USD ki Yahoo feed 4 decimal par round hoti hai aur model is pair par train nahi hua — ye direction sab se kamzor darjay ki hai, is par trade mat lo. Doosra pair behtar hai."
        : "Is pair ki 1m feed asli 1m nahi hai (close-only ya har 2 minute wali) aur model is par train nahi hua — ye direction sab se kamzor darjay ki hai, is par trade mat lo. 5m behtar hai.";
  }
  // Rollover, forex/metals/DXY par. Signal candle aur trade honay wali
  // candle dono dekho: 30m par 20:30 ka signal warna seedha 21:00 ki patli
  // candle trade karta, aur training mein wo candle thi hi nahi.
  const tradedAt = last.t + intervalSec * 1000;
  if (!crypto && (new Date(last.t).getUTCHours() >= 21 || new Date(tradedAt).getUTCHours() >= 21)) {
    forceWarning =
      "Ye rollover ka waqt hai (21:00–24:00 UTC, Pakistan mein raat 2 se subah 5) — test mein is waqt ke forex signals jhoote nikle thay. Direction sirf maloomat ke liye hai, sab se kamzor darja, is par trade mat lo. Crypto 24/7 khula hai.";
  }
  if (candles.length < 200) {
    return {
      status: "unavailable",
      reason: "Is pair ki pichli candles kam aayen — model ko kam az kam 200 chahiyein. Thori dair baad dobara try karo.",
    };
  }

  try {
    const secs = candles.map((c) => ({ ...c, t: Math.floor(c.t / 1000) }));
    const f = computeFeatures(secs, intervalSec, symbol);
    if (!f) return { status: "unavailable", reason: "Indicators tayyar nahi hue. Dobara try karo." };

    const model = DIRECTION_MODELS[interval] as { features: string[] };
    if (f.names.join() !== model.features.slice(0, f.names.length).join()) {
      return { status: "unavailable", reason: "Model ke features mail nahi kha rahe — signal roka gaya hai." };
    }
    // DXY sirf is candle tak: der se aayi confirmation mein aagay ki candle
    // features mein nahi ghusni chahiye.
    const dxy = (args.dxyCandles ?? [])
      .filter((c) => c.t <= last.t)
      .map((c) => ({ ...c, t: Math.floor(c.t / 1000) }));
    const extra = model.features.length > f.names.length
      ? (dxyValues(dxy, intervalSec, f.t) as number[])
      : [];
    const pUp = predictFeatures(model, [...f.values, ...extra]) as number;
    const dirScore = Math.max(pUp, 1 - pUp);
    const mlDir = pUp >= 0.5 ? 1 : -1;

    const points = exhaustionPoints(f) as { score: number; near: number };
    const cand = (interval === "1m" ? exhaustionDirection(f) : candidateDirection(f)) as number;
    const gate = !cand
      ? null
      : (exhaustionDirection(f) as number) !== 0
        ? ("exhaustion" as const)
        : ("mean_reversion" as const);

    // Score: 5m par candidate model ka p(win), baqi par direction model ki
    // razamandi gate ki taraf. Dono andar ke number hain.
    let score: number | null = null;
    if (cand) {
      if (interval === "5m") {
        if (f.names.join() !== model5mCandidate.features.slice(0, f.names.length).join()) {
          return { status: "unavailable", reason: "Model ke features mail nahi kha rahe — signal roka gaya hai." };
        }
        score = predictFeatures(model5mCandidate, [...f.values, cand]) as number;
      } else {
        score = cand > 0 ? pUp : 1 - pUp;
      }
    }

    const kind = cand ? ("candidate" as const) : points.near ? ("near" as const) : ("ml_only" as const);
    const dir = cand || points.near || mlDir;

    // Darja. 5m ki haddein candidate score par hain, baqi ki razamandi par,
    // aur 15m par MAZBOOT banta hi nahi.
    let tier: Tier = "kamzor";
    if (interval === "5m") {
      if (crypto && kind === "candidate" && (score ?? 0) >= 0.55) tier = "mazboot";
      else if ((kind === "candidate" && (score ?? 0) >= 0.52) || (crypto && kind !== "ml_only")) tier = "theek";
    } else {
      // Razamandi sakht > 0.5 hai, test ke sign(p-0.5) ki tarah.
      const agreed = kind === "candidate" && (score ?? 0) > 0.5;
      if (interval !== "15m" && crypto && agreed) tier = "mazboot";
      else if (agreed || (crypto && kind !== "ml_only")) tier = "theek";
    }
    // 22 Dec 2026 walk-forward filters (5m, 29 Sep-19 Dec, OOS folds):
    // forex THEEK London/NY (07-17 UTC) sirf 50-51% jeeta (n=2,538),
    // Asian 55.7% (n=1,324) — un hours mein darja KAMZOR kar do.
    // MAZBOOT mein ADX>0.4 wala hissa 54.3% tha (n=525), ADX<=0.4 wala
    // 60.7% (n=875) — tez trend mein darja THEEK kar do. Dono tabdeeli
    // darja neeche karti hain, is liye screen ka Win% ab bhi ehtiyaat hai.
    if (interval === "5m" && !crypto && tier === "theek") {
      const hourUtc = new Date(last.t).getUTCHours();
      if (hourUtc >= 7 && hourUtc < 17) tier = "kamzor";
    }
    if (interval === "5m" && tier !== "kamzor") {
      const adxIdx = f.names.indexOf("adx");
      const adxVal = adxIdx >= 0 ? f.values[adxIdx] : null;
      if (adxVal != null && Number.isFinite(adxVal) && adxVal > 0.4)
        tier = tier === "mazboot" ? "theek" : "kamzor";
    }

    // 22 Dec 2026 combo (5m, 6 OOS folds, har fold positive): price EMA20 se
    // 2xATR se zyada door direction ke khilaf (Keltner-outside fade) AUR
    // return autocorrelation50 < -0.1 (mean-reverting regime) ho to THEEK
    // setup 61.2% jeeta (n=585) — MAZBOOT darja banta hai. Grade sim:
    // MAZBOOT 60.89% (n=1460), THEEK 54.66% (n=3648). Discovery aur test ek
    // hi data hai, is liye scope line mein ehtiyaat likhi hai.
    if (interval === "5m" && tier === "theek" && !forceWarning) {
      const cs = candles;
      let ema20 = cs[0]?.c ?? 0;
      const k = 2 / 21;
      for (const c of cs) ema20 = c.c * k + ema20 * (1 - k);
      // Wilder ATR14
      let atr = 0;
      const trs: number[] = [];
      for (let i = 0; i < cs.length; i++) {
        const c = cs[i]!; const pc = i > 0 ? cs[i - 1]!.c : c.c;
        trs.push(Math.max(c.h - c.l, Math.abs(c.h - pc), Math.abs(c.l - pc)));
      }
      atr = trs.slice(0, 14).reduce((a, b) => a + b, 0) / 14;
      for (let i = 14; i < trs.length; i++) atr = (atr * 13 + trs[i]!) / 14;
      const kcPos = atr > 0 ? (last.c - ema20) / (2 * atr) : 0;
      // Return autocorrelation, aakhri 50 log returns vs un se pehle walay
      const rets: number[] = [];
      for (let i = 1; i < cs.length; i++) rets.push(Math.log(cs[i]!.c / cs[i - 1]!.c));
      const win = rets.slice(-51);
      let autocorr = 0;
      if (win.length === 51) {
        const x = win.slice(1), y = win.slice(0, 50);
        const mx = x.reduce((a, b) => a + b, 0) / 50, my = y.reduce((a, b) => a + b, 0) / 50;
        let num = 0, dx = 0, dy = 0;
        for (let i = 0; i < 50; i++) { num += (x[i]! - mx) * (y[i]! - my); dx += (x[i]! - mx) ** 2; dy += (y[i]! - my) ** 2; }
        autocorr = dx > 0 && dy > 0 ? num / Math.sqrt(dx * dy) : 0;
      }
      if (-dir * kcPos > 1 && autocorr < -0.1) tier = "mazboot";
    }
    if (forceWarning) tier = "kamzor";
    const stats = TIERS[interval].stats[tier];
    if (!stats) return { status: "unavailable", reason: "Is timeframe par ye darja naapa hi nahi gaya — signal roka gaya hai." };

    // Scan ki tartib wohi jo diagnosis ne asal scans par chalayi thi:
    // darja pehle, phir candidate score, stretch points, ML yaqeen.
    const sub = kind === "candidate"
      ? 0.6 + (score ?? 0) / 3
      : kind === "near"
        ? 0.3 + points.score / 20
        : dirScore / 10;

    return {
      status: "assessed",
      kind,
      gate,
      direction: dir > 0 ? "BUY" : "SELL",
      tier,
      tierStats: { ...stats, scope: TIERS[interval].scope },
      score,
      dirScore,
      stretch: points.score,
      rank: TIER_VALUE[tier] + sub / 10,
      warning: forceWarning,
    };
  } catch {
    // Fail closed. Rule par gir jana chup chaap wo configuration chala deta
    // jis ke numbers screen dikha hi nahi rahi.
    return { status: "unavailable", reason: "Model is waqt jawab nahi de raha — signal roka gaya hai. Thori dair baad dobara try karo." };
  }
}
