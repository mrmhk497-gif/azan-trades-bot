// ML gate+rank for binary signals — integration of ml/ (19 Dec 2026).
//
// The model never picks a direction on its own. A rule gate decides which
// candles are worth ranking at all, and the model only filters those
// candidates. That architecture is what the walk-forward actually supported
// (ml/REPORT.md); a standalone direction model was weaker and its raw score
// must never be printed to members as a win probability.
//
//   5m  gate = exhaustion OR Bollinger+RSI mean-reversion
//       (candidateDirection in ml/inference.js, the exact gate the
//       two-stage test ran), ranked by model_5m_candidate.json.
//       Signal at raw score >= 0.55, the report's recommended operating
//       point; >= 0.58 is the strong tier. Out-of-sample 21 Nov-19 Dec:
//       54.6% (n=2,511 non-tie, ~91 signals/day across 20 pairs),
//       crypto 58.2% (n=993), forex+metals 52.2% (n=1,518). At 0.52 it was
//       54.0% with ~157/day — Azan can trade selectivity for volume by
//       changing ML_THRESHOLDS below, but RESEARCH_BACKTEST in actions.ts
//       must change with it, or the UI would quote a test that isn't running.
//   1m  gate = exhaustion only, kept when the 1m direction model agrees
//       (score in the gate's direction > 0.5; >= 0.55 strong). No 1m
//       candidate model exists because its ranking quintiles didn't rise.
//       Out-of-sample, 3 test days 16-18 Dec: 54.7% (n=2,110, ~724/day
//       across 17 pairs), crypto 58.1% (n=702), forex+metals 53.0%
//       (n=1,408). Three days is one regime, not a robust estimate.
//
// Neither model used here takes DXY features (only the standalone 5m
// direction model does, and it isn't running), so integration adds no extra
// network fetch and no latency beyond feature computation on ~320 candles.
//
// Exclusions are part of the tested configuration, not decoration. The
// models never trained on EUR/USD (Yahoo rounds it to 4 decimals and the
// first model learned that rounding bounce), on GBP/USD 1m (close-only
// bars), or on forex/metals from 21:00 UTC (rollover into the thin Asian
// open). A signal the model was never trained to make isn't a signal, so
// those return "excluded" and the caller says NO TRADE with the reason.

import { computeFeatures } from "../../ml/features.js";
import {
  candidateDirection,
  exhaustionDirection,
  predict,
  predictFeatures,
} from "../../ml/inference.js";
import model1m from "../../ml/model_1m.json";
import model5mCandidate from "../../ml/model_5m_candidate.json";

export type MlCandle = { t: number; o: number; h: number; l: number; c: number; v: number };

export const ML_THRESHOLDS = {
  // 5m raw candidate score. 0.55 ~= 91 signals/day over 20 pairs
  // (crypto ~12/pair/day, forex ~3/pair/day), so a scan finds setups while
  // a single random pair usually won't have one. Pre-alerts stay broader
  // than this on purpose — see binaryStateFor.
  "5m": { signal: 0.55, strong: 0.58 },
  // 1m is agreement, not a score cut: > 0.5 in the gate's direction.
  "1m": { signal: 0.5, strong: 0.55 },
} as const;

export type MlAssessment =
  | { status: "excluded"; code: "data_unreliable" | "session_excluded"; reason: string }
  | { status: "unavailable"; reason: string }
  | { status: "no_candidate" }
  | {
      status: "candidate";
      direction: "BUY" | "SELL";
      gate: "exhaustion" | "mean_reversion";
      /** Raw model score. Internal ranking number — never show as a %. */
      score: number;
      pass: boolean;
      strong: boolean;
    };

const CRYPTO = ["BTC-USD", "ETH-USD", "SOL-USD"];
// Trained pair lists live in each model's meta; these are the server pairs
// that aren't in them. AUD/USD and NZD/USD 1m already stop earlier in
// decideBinary (BAD_1M_PAIRS), but they belong here too so this module is
// correct on its own.
const EXCLUDED: Record<string, string[]> = {
  "5m": ["EUR/USD"],
  "1m": ["EUR/USD", "GBP/USD", "AUD/USD", "NZD/USD"],
};

/**
 * Assess the LAST candle in `candles` (closed for a confirmation, forming
 * for a provisional pre-alert — the caller decides, and says which).
 * Candle times are milliseconds here; ml/ wants epoch seconds.
 */
export function assessMl(args: {
  symbol: string;
  interval: "1m" | "5m";
  intervalSec: number;
  candles: MlCandle[];
}): MlAssessment {
  const { symbol, interval, intervalSec, candles } = args;
  const last = candles[candles.length - 1];
  if (!last) return { status: "unavailable", reason: "Candle nahi mili." };

  if ((EXCLUDED[interval] ?? []).includes(symbol)) {
    return {
      status: "excluded",
      code: "data_unreliable",
      reason:
        symbol === "EUR/USD"
          ? "EUR/USD par bot signal nahi deta — Yahoo isay 4 decimal par round karta hai, aur test mein model ne wahi rounding seekh li thi jo broker ki feed par hoti hi nahi. Us par number acha lagta tha, asal mein jhoot tha. Doosra pair chuno."
          : "Is pair ki 1m feed asli 1m nahi hai (close-only ya har 2 minute wali), is liye model is par train hi nahi hua. 5m use karo, ya doosra pair chuno.",
    };
  }
  // Rollover exclusion, candle open time in UTC, forex/metals/DXY only.
  if (!CRYPTO.includes(symbol) && new Date(last.t).getUTCHours() >= 21) {
    return {
      status: "excluded",
      code: "session_excluded",
      reason:
        "Ye rollover ka waqt hai (21:00–24:00 UTC, Pakistan mein raat 2 se subah 5) — New York band ho raha hai aur Asia patla khula hai. Test mein is waqt ke forex signals jhoote nikle thay, is liye model is session par signal nahi deta. Crypto 24/7 khula hai, ya subah ka intezar karo.",
    };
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
    const th = ML_THRESHOLDS[interval];

    if (interval === "5m") {
      const cand = candidateDirection(f) as number;
      if (!cand) return { status: "no_candidate" };
      if (f.names.join() !== model5mCandidate.features.slice(0, f.names.length).join()) {
        return { status: "unavailable", reason: "Model ke features mail nahi kha rahe — signal roka gaya hai." };
      }
      const score = predictFeatures(model5mCandidate, [...f.values, cand]) as number;
      return {
        status: "candidate",
        direction: cand > 0 ? "BUY" : "SELL",
        gate: (exhaustionDirection(f) as number) !== 0 ? "exhaustion" : "mean_reversion",
        score,
        pass: score >= th.signal,
        strong: score >= th.strong,
      };
    }

    const gate = exhaustionDirection(f) as number;
    if (!gate) return { status: "no_candidate" };
    const r = predict(model1m, secs, intervalSec, symbol) as { pUp: number } | null;
    if (!r) return { status: "unavailable", reason: "Indicators tayyar nahi hue. Dobara try karo." };
    const score = gate > 0 ? r.pUp : 1 - r.pUp;
    return {
      status: "candidate",
      direction: gate > 0 ? "BUY" : "SELL",
      gate: "exhaustion",
      score,
      pass: score > th.signal, // strict, matching sign(p-0.5) in the test
      strong: score >= th.strong,
    };
  } catch {
    // Fail closed. Falling back to the rule alone would quietly run a
    // configuration whose backtest numbers the UI isn't showing.
    return { status: "unavailable", reason: "Model is waqt jawab nahi de raha — signal roka gaya hai. Thori dair baad dobara try karo." };
  }
}
