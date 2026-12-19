// Pure-JS LightGBM inference for the Azan Trades Bot ML models.
// No dependencies, runs in a Netlify function. Verified against Python
// (scripts/verify_js.py) on real candles.
//
//   import { predict, candidateDirection } from "./inference.js";
//   import model5m from "./model_5m.json" with { type: "json" };
//
//   const r = predict(model5m, candles, 300, "BTC-USD");
//   // r = { pUp, pUpCalibrated, score, direction, t, features } | null
//   // score = max(pUp, 1-pUp) — this is the number the threshold tables use.
//   // direction is "BUY" | "SELL" for the NEXT candle. It is always present;
//   // the caller decides the threshold and prints NO TRADE below it.
//
// Candles: closed, oldest-first, [{t,o,h,l,c,v}], t = epoch SECONDS of bar
// open, at least 200 of them. The live engine keeps t in milliseconds, so
// divide by 1000 on the way in.
import { computeFeatures } from "./features.js";

function treeValue(nodes, x) {
  let i = 0;
  for (;;) {
    const node = nodes[i];
    if (node.length === 1) return node[0];
    const [feature, threshold, left, right, defaultLeft, missingIsNan] = node;
    let v = x[feature];
    // LightGBM exactly: a NaN only follows default_left when the split was
    // trained with missing values; otherwise it is compared as 0.0.
    if (Number.isNaN(v) && !missingIsNan) v = 0;
    i = Number.isNaN(v) ? (defaultLeft ? left : right) : v <= threshold ? left : right;
  }
}

export function predictFeatures(model, values) {
  let margin = 0;
  for (const tree of model.trees) margin += treeValue(tree, values);
  return 1 / (1 + Math.exp(-margin));
}

export function calibrate(model, p) {
  const { platt_a: a, platt_b: b } = model.meta;
  if (a == null) return p;
  const q = Math.min(1 - 1e-6, Math.max(1e-6, p));
  return 1 / (1 + Math.exp(-(a * Math.log(q / (1 - q)) + b)));
}

// DXY cross-asset values for the 5m model. Exact-timestamp match only: on a
// crypto weekend the DXY bar does not exist, and NaN is what training saw.
export function dxyValues(dxyCandles, intervalSec, t) {
  if (!dxyCandles || !dxyCandles.length || dxyCandles[dxyCandles.length - 1].t !== t) return [NaN, NaN, NaN, NaN];
  const f = computeFeatures(dxyCandles, intervalSec, "DXY");
  if (!f) return [NaN, NaN, NaN, NaN];
  return ["ret1", "ret5", "ret20", "rsi14"].map((k) => f.values[f.names.indexOf(k)]);
}

export function predict(model, candles, intervalSec, pair, dxyCandles = null) {
  const f = computeFeatures(candles, intervalSec, pair);
  if (!f) return null;
  if (f.names.join() !== model.features.slice(0, f.names.length).join()) {
    throw new Error("feature order mismatch between features.js and the model");
  }
  const extra = model.features.length > f.names.length ? dxyValues(dxyCandles, intervalSec, f.t) : [];
  const pUp = predictFeatures(model, [...f.values, ...extra]);
  return {
    pUp,
    pUpCalibrated: calibrate(model, pUp),
    score: Math.max(pUp, 1 - pUp),
    direction: pUp >= 0.5 ? "BUY" : "SELL",
    t: f.t,
    features: f,
  };
}

// The exhaustion half of the gate on its own. 1m uses only this (the 1m
// candidate model did not rank cleanly, so 1m is exhaustion + direction-model
// agreement — see REPORT.md); 5m uses the full gate below.
// Exhaustion ke points, ML features se (ATR 14). Darja (MAZBOOT/THEEK/
// KAMZOR) inhi points se banta hai — server ka display score ATR(10) use
// karta hai, aur sarhad wali candle par dono ek point alag ho sakte hain,
// is liye darja tay karne wali jagah sirf ye hai. `near` qareebi setup hai:
// 2+ points, sirf ek taraf. Volatility ki hadd (atr_rank100) near par nahi
// lagti — wo sirf gate ki hai, aur darjon ka naap isi tarah hua tha.
export function exhaustionPoints(f) {
  const g = (k) => f.values[f.names.indexOf(k)];
  const rsi = g("rsi14") * 50 + 50;
  let buy = 0, sell = 0;
  if (rsi < 35) buy += rsi < 25 ? 2 : 1;
  if (rsi > 65) sell += rsi > 75 ? 2 : 1;
  if (g("body_atr") <= -0.8) buy += g("body_atr") <= -1.3 ? 2 : 1;
  if (g("body_atr") >= 0.8) sell += g("body_atr") >= 1.3 ? 2 : 1;
  if (g("dist_ema50") <= -2.5) buy++;
  if (g("dist_ema50") >= 2.5) sell++;
  return {
    buy, sell,
    score: Math.max(buy, sell),
    near: buy >= 2 && !sell ? 1 : sell >= 2 && !buy ? -1 : 0,
    atrRank100: g("atr_rank100"),
  };
}

export function exhaustionDirection(f) {
  const { buy, sell, atrRank100 } = exhaustionPoints(f);
  return atrRank100 >= 0.1
    ? buy >= 3 && !sell ? 1 : sell >= 3 && !buy ? -1 : 0
    : 0;
}

// The two-stage gate, in one place so server and backtest agree:
// exhaustion (the v2 rule) first, Bollinger+RSI mean-reversion otherwise.
// Returns +1 / -1 / 0 from a feature map produced by computeFeatures.
export function candidateDirection(f) {
  const g = (k) => f.values[f.names.indexOf(k)];
  const rsi = g("rsi14") * 50 + 50;
  const exhaustion = exhaustionDirection(f);
  if (exhaustion) return exhaustion;
  if (g("s_bb_bounce") === 1 && rsi < 32) return 1;
  if (g("s_bb_bounce") === -1 && rsi > 68) return -1;
  return 0;
}

// Candidate win probability from model_5m_candidate.json, or null when the
// gate produced no candidate at all.
export function candidateWinProbability(candidateModel, f) {
  const cand = candidateDirection(f);
  if (!cand) return null;
  return { direction: cand > 0 ? "BUY" : "SELL", cand, pWin: predictFeatures(candidateModel, [...f.values, cand]) };
}
