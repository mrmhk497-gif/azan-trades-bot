// Causal feature computation for the Azan Trades Bot ML model.
// Exact mirror of scripts/features.py (verified by scripts/verify_js.py).
//
// Input:  closed candles oldest-first [{t,o,h,l,c,v}] where t is epoch SECONDS
//         of the bar open. Supply at least 200 candles; 320 is what the live
//         fetcher already returns and is plenty.
// Output: { names: [...118], values: [...] } for the LAST candle, or null if
//         there is not enough history. Row i uses only candles <= i; swings are
//         confirmed with 3 bars each side, so nothing here can repaint.

const NAN = NaN;
const shift = (x, k, fill = NAN) => x.map((_, i) => (i - k >= 0 && i - k < x.length ? x[i - k] : fill));
const map2 = (a, b, f) => a.map((v, i) => f(v, b[i]));
const div = (a, b) => map2(a, b, (x, y) => x / y);
const sub = (a, b) => (Array.isArray(b) ? map2(a, b, (x, y) => x - y) : a.map((x) => x - b));
const sign = Math.sign;

function ema(x, n) {
  const k = 2 / (n + 1), out = [x[0]];
  for (let i = 1; i < x.length; i++) out.push(x[i] * k + out[i - 1] * (1 - k));
  return out;
}
function wilder(x, n) {
  const out = new Array(x.length).fill(NAN);
  if (x.length < n) return out;
  out[n - 1] = x.slice(0, n).reduce((a, b) => a + b, 0) / n;
  for (let i = n; i < x.length; i++) out[i] = (out[i - 1] * (n - 1) + x[i]) / n;
  return out;
}
function rsiWilder(c, n = 14) {
  const d = c.map((v, i) => (i ? v - c[i - 1] : 0));
  const au = wilder(d.slice(1).map((v) => (v > 0 ? v : 0)), n);
  const ad = wilder(d.slice(1).map((v) => (v < 0 ? -v : 0)), n);
  const out = new Array(c.length).fill(50);
  for (let i = 0; i < au.length; i++) {
    let r;
    if (ad[i] === 0 && au[i] === 0) r = 50;
    else { const rs = ad[i] > 0 ? au[i] / ad[i] : 1e9; r = 100 - 100 / (1 + rs); }
    out[i + 1] = Number.isNaN(r) ? 50 : r;
  }
  return out;
}
// pandas rolling(n, min_periods=n): NaN unless the window is full and clean.
function roll(x, n, fn) {
  return x.map((_, i) => {
    if (i < n - 1) return NAN;
    const w = x.slice(i - n + 1, i + 1);
    if (w.some((v) => Number.isNaN(v))) return NAN;
    if (fn === "mean") return w.reduce((a, b) => a + b, 0) / n;
    if (fn === "sum") return w.reduce((a, b) => a + b, 0);
    if (fn === "max") return Math.max(...w);
    if (fn === "min") return Math.min(...w);
    const m = w.reduce((a, b) => a + b, 0) / n; // std, ddof=1
    return Math.sqrt(w.reduce((a, b) => a + (b - m) ** 2, 0) / (n - 1));
  });
}
function rankPct(x, n) {
  return x.map((v, i) => {
    if (i < n - 1) return NAN;
    const w = x.slice(i - n + 1, i + 1);
    if (w.some((q) => Number.isNaN(q))) return NAN;
    let less = 0, equal = 0;
    for (const q of w) { if (q < v) less++; else if (q === v) equal++; }
    return (less + (equal + 1) / 2) / n;
  });
}
function confirmedSwings(h, l, order = 3) {
  const n = h.length;
  const sh = Array(n).fill(NAN), sl = Array(n).fill(NAN), sh2 = Array(n).fill(NAN), sl2 = Array(n).fill(NAN);
  const highs = [], lows = [];
  for (let i = 0; i < n; i++) {
    const j = i - order;
    if (j >= order) {
      let isH = true, isL = true;
      for (let k = -order; k <= order; k++) if (k) { if (!(h[j] > h[j + k])) isH = false; if (!(l[j] < l[j + k])) isL = false; }
      if (isH) highs.push(h[j]);
      if (isL) lows.push(l[j]);
    }
    if (highs.length) sh[i] = highs[highs.length - 1];
    if (highs.length > 1) sh2[i] = highs[highs.length - 2];
    if (lows.length) sl[i] = lows[lows.length - 1];
    if (lows.length > 1) sl2[i] = lows[lows.length - 2];
  }
  return [sh, sl, sh2, sl2];
}
function fracdiffLog(c, d = 0.35, K = 50) {
  const w = [1];
  for (let k = 1; k < K; k++) w.push(-w[w.length - 1] * (d - k + 1) / k);
  const x = c.map(Math.log), out = new Array(c.length).fill(NAN);
  for (let i = K - 1; i < c.length; i++) {
    let s = 0;
    for (let k = 0; k < K; k++) s += w[k] * (x[i - k] - x[i]);
    out[i] = s;
  }
  return out;
}

export function computeFeatures(candlesIn, intervalSec, pair = "") {
  const rows = computeAll(candlesIn, intervalSec, pair);
  if (!rows || rows.values.length < 120) return null;
  return { names: rows.names, values: rows.values[rows.values.length - 1], t: candlesIn[candlesIn.length - 1].t };
}

export function computeAll(candlesIn, intervalSec, pair = "") {
  if (!candlesIn || candlesIn.length < 130) return null;
  const cs = candlesIn.map((d) => ({ ...d }));
  for (let i = 0; i < cs.length; i++) {           // Yahoo close-only bars, as the live engine
    if (cs[i].h !== cs[i].l) continue;
    const pc = i > 0 ? cs[i - 1].c : cs[i].c;
    cs[i].o = pc; cs[i].h = Math.max(pc, cs[i].c); cs[i].l = Math.min(pc, cs[i].c);
  }
  const t = cs.map((d) => d.t), o = cs.map((d) => d.o), h = cs.map((d) => d.h),
        l = cs.map((d) => d.l), c = cs.map((d) => d.c), n = cs.length, F = {};
  const pc = shift(c, 1, c[0]);
  const tr = c.map((_, i) => Math.max(h[i] - l[i], Math.abs(h[i] - pc[i]), Math.abs(l[i] - pc[i])));
  const atr = wilder(tr, 14), atr50 = wilder(tr, 50);
  const A = atr.map((v) => (v > 0 && Number.isFinite(v) ? v : NAN));
  const rng = c.map((_, i) => (h[i] - l[i] > 0 ? h[i] - l[i] : NAN));
  const body = sub(c, o);
  const ret = c.map((v, i) => (i ? Math.log(v / pc[i]) : 0));
  for (const k of [1, 2, 3, 5, 10, 20, 50]) F[`ret${k}`] = div(sub(c, shift(c, k)), A);
  for (const k of [1, 2, 3, 4]) F[`retlag${k}`] = shift(div(sub(c, shift(c, 1)), A), k);
  F.ret_accel = sub(F.ret3, shift(F.ret3, 3));
  F.fracdiff = fracdiffLog(c).map((v, i) => v / (A[i] / c[i]) / 10);
  F.body_atr = div(body, A); F.range_atr = div(sub(h, l), A);
  F.body_ratio = div(body, rng);
  F.upper_wick = c.map((_, i) => (h[i] - Math.max(o[i], c[i])) / rng[i]);
  F.lower_wick = c.map((_, i) => (Math.min(o[i], c[i]) - l[i]) / rng[i]);
  F.close_pos = div(sub(c, l), rng);
  F.body_atr_1 = shift(F.body_atr, 1); F.body_atr_2 = shift(F.body_atr, 2);
  F.range_atr_1 = shift(F.range_atr, 1);
  F.gap_open = div(sub(o, shift(c, 1)), A);
  F.gap_time = t.map((v, i) => (i && v - t[i - 1] > intervalSec * 1.5 ? 1 : 0));
  F.atr_pct = atr.map((v, i) => v / c[i] * 1000);
  F.atr_ratio = atr.map((v, i) => v / (atr50[i] > 0 ? atr50[i] : NAN));
  F.atr_rank100 = rankPct(atr, 100);
  const sma20 = roll(c, 20, "mean"), sd20 = roll(c, 20, "std");
  const bbU = sma20.map((v, i) => v + 2 * sd20[i]), bbL = sma20.map((v, i) => v - 2 * sd20[i]);
  F.bb_pctb = c.map((v, i) => (v - bbL[i]) / (bbU[i] - bbL[i] > 0 ? bbU[i] - bbL[i] : NAN));
  F.bb_squeeze = div(sub(bbU, bbL), A);
  F.bbw_rank100 = rankPct(sub(bbU, bbL), 100);
  for (const k of [10, 20]) {
    const path = roll(c.map((v, i) => Math.abs(i ? v - c[i - 1] : 0)), k, "sum");
    F[`efficiency${k}`] = c.map((v, i) => Math.abs(v - shift(c, k)[i]) / (path[i] > 0 ? path[i] : NAN));
  }
  const dirc = c.map((v, i) => sign(i ? v - c[i - 1] : 0));
  F.choppiness15 = roll(dirc.map((v, i) => (v !== (i ? dirc[i - 1] : 0) ? 1 : 0)), 15, "mean");
  F.vol_of_ret20 = roll(ret, 20, "std").map((v, i) => v / (A[i] / c[i]));
  const e5 = ema(c, 5), e9 = ema(c, 9), e13 = ema(c, 13), e21 = ema(c, 21), e50 = ema(c, 50);
  const e8 = ema(c, 8), e20 = ema(c, 20), e55 = ema(c, 55), e14 = ema(c, 14), e100 = ema(c, 100);
  F.dist_ema9 = div(sub(c, e9), A); F.dist_ema21 = div(sub(c, e21), A); F.dist_ema50 = div(sub(c, e50), A);
  F.ema9_21 = div(sub(e9, e21), A); F.ema21_50 = div(sub(e21, e50), A); F.ema8_55 = div(sub(e8, e55), A);
  F.ema21_slope5 = div(sub(e21, shift(e21, 5)), A); F.ema50_slope10 = div(sub(e50, shift(e50, 10)), A);
  F.ema_stack = c.map((_, i) => sign(e9[i] - e21[i]) + sign(e21[i] - e50[i]) + sign(c[i] - e9[i]));
  const r14 = rsiWilder(c, 14), r7 = rsiWilder(c, 7);
  F.rsi14 = r14.map((v) => (v - 50) / 50); F.rsi7 = r7.map((v) => (v - 50) / 50);
  F.rsi14_chg5 = sub(r14, shift(r14, 5)).map((v) => v / 50);
  F.rsi14_chg1 = sub(r14, shift(r14, 1)).map((v) => v / 50);
  const ll14 = roll(l, 14, "min"), hh14 = roll(h, 14, "max");
  const stoch = c.map((v, i) => 100 * (v - ll14[i]) / (hh14[i] - ll14[i] > 0 ? hh14[i] - ll14[i] : NAN));
  F.stoch_k = stoch.map((v) => (v - 50) / 50); F.stoch_d = roll(stoch, 3, "mean").map((v) => (v - 50) / 50);
  const macd = sub(ema(c, 12), ema(c, 26)), msig = ema(macd, 9);
  F.macd_atr = div(macd, A); F.macd_hist = div(sub(macd, msig), A);
  F.macd_hist_chg = sub(F.macd_hist, shift(F.macd_hist, 1));
  const pdm = c.map((_, i) => { const up = h[i] - (i ? h[i - 1] : h[0]), dn = (i ? l[i - 1] : l[0]) - l[i]; return up > dn && up > 0 ? up : 0; });
  const mdm = c.map((_, i) => { const up = h[i] - (i ? h[i - 1] : h[0]), dn = (i ? l[i - 1] : l[0]) - l[i]; return dn > up && dn > 0 ? dn : 0; });
  const pdi = wilder(pdm, 14).map((v, i) => 100 * v / A[i]);
  const mdi = wilder(mdm, 14).map((v, i) => 100 * v / A[i]);
  const dx = c.map((_, i) => 100 * Math.abs(pdi[i] - mdi[i]) / (pdi[i] + mdi[i] > 0 ? pdi[i] + mdi[i] : NAN));
  F.adx = dx.map((_, i) => {                       // rolling(14, min_periods=1).mean()
    const w = dx.slice(Math.max(0, i - 13), i + 1).filter((v) => !Number.isNaN(v));
    return w.length ? w.reduce((a, b) => a + b, 0) / w.length / 100 : NAN;
  });
  F.di_diff = sub(pdi, mdi).map((v) => v / 100);
  const atr10 = wilder(tr, 10);
  const ub = c.map((_, i) => (h[i] + l[i]) / 2 + 3 * atr10[i]);
  const lb = c.map((_, i) => (h[i] + l[i]) / 2 - 3 * atr10[i]);
  const fub = [...ub], flb = [...lb], st = new Array(n).fill(1);
  for (let i = 1; i < n; i++) {
    fub[i] = ub[i] < fub[i - 1] || c[i - 1] > fub[i - 1] ? ub[i] : fub[i - 1];
    flb[i] = lb[i] > flb[i - 1] || c[i - 1] < flb[i - 1] ? lb[i] : flb[i - 1];
    st[i] = c[i] > fub[i - 1] ? 1 : c[i] < flb[i - 1] ? -1 : st[i - 1];
  }
  F.supertrend = st;
  F.supertrend_flip = st.map((v, i) => (v !== (i ? st[i - 1] : st[0]) ? v : 0));
  const [sh, sl, sh2, sl2] = confirmedSwings(h, l, 3);
  F.dist_swing_h = div(sub(sh, c), A); F.dist_swing_l = div(sub(c, sl), A);
  F.struct_trend = c.map((_, i) => sign(sh[i] - sh2[i]) + sign(sl[i] - sl2[i]));
  for (const k of [20, 50]) {
    const hh = roll(h, k, "max"), ll = roll(l, k, "min");
    F[`range_pos${k}`] = c.map((v, i) => (v - ll[i]) / (hh[i] - ll[i] > 0 ? hh[i] - ll[i] : NAN));
    F[`dist_high${k}`] = div(sub(hh, c), A); F[`dist_low${k}`] = div(sub(c, ll), A);
  }
  F.round_dist = c.map((v, i) => {
    const step = 10 ** (Math.floor(Math.log10(Math.max(v, 1e-9))) - 2);
    const q = v / step, fl = Math.floor(q), frac = q - fl;
    // numpy rounds half to even; prices land exactly on .5 all the time
    const r = frac > 0.5 || (frac === 0.5 && fl % 2 !== 0) ? fl + 1 : fl;
    return (q - r) * step / A[i];
  });
  F.sweep = c.map((_, i) => (h[i] > sh[i] && c[i] < sh[i] ? -1 : l[i] < sl[i] && c[i] > sl[i] ? 1 : 0));
  F.bos = c.map((_, i) => (c[i] > sh[i] ? 1 : c[i] < sl[i] ? -1 : 0));
  for (const [mult, tag] of [[3, "htf3"], [12, "htf12"]]) {
    const blk = t.map((v) => Math.floor(v / (intervalSec * mult)));
    const order = [...new Set(blk)].sort((a, b) => a - b);
    const firstO = {}, lastC = {}, firstOpen = {};
    blk.forEach((b, i) => { if (!(b in firstO)) { firstO[b] = o[i]; firstOpen[b] = o[i]; } lastC[b] = c[i]; });
    const prevBody = {};
    order.forEach((b, j) => { prevBody[b] = j ? lastC[order[j - 1]] - firstOpen[order[j - 1]] : NAN; });
    let runH = NAN, runL = NAN, pos = 0, cur = null;
    const hb = [], hp = [], hpr = [], hpb = [];
    for (let i = 0; i < n; i++) {
      if (blk[i] !== cur) { cur = blk[i]; runH = h[i]; runL = l[i]; pos = 0; }
      else { runH = Math.max(runH, h[i]); runL = Math.min(runL, l[i]); pos++; }
      hb.push((c[i] - firstO[blk[i]]) / A[i]);
      hp.push((c[i] - runL) / (runH - runL > 0 ? runH - runL : NAN));
      hpr.push(pos / mult); hpb.push(prevBody[blk[i]] / A[i]);
    }
    F[`${tag}_body`] = hb; F[`${tag}_pos`] = hp; F[`${tag}_prog`] = hpr; F[`${tag}_prev_body`] = hpb;
  }
  const green = c.map((v, i) => (v > o[i] ? 1 : 0)), red = c.map((v, i) => (v < o[i] ? 1 : 0));
  const doji = c.map((_, i) => (Math.abs(body[i]) < 0.1 * (h[i] - l[i]) ? 1 : 0));
  const col = body.map(sign), streak = [];
  for (let i = 0; i < n; i++) streak.push(i && col[i] === col[i - 1] && col[i] !== 0 ? streak[i - 1] + col[i] : col[i]);
  F.streak = streak.map((v) => Math.max(-8, Math.min(8, v)));
  F.green5 = roll(green, 5, "mean"); F.green10 = roll(green, 10, "mean"); F.doji5 = roll(doji, 5, "mean");
  const g3 = green.map((v, i) => v + (green[i - 1] || 0) + (green[i - 2] || 0));
  const r3 = red.map((v, i) => v + (red[i - 1] || 0) + (red[i - 2] || 0));
  F.mhi_minority = c.map((_, i) => (g3[i] > r3[i] ? -1 : r3[i] > g3[i] ? 1 : 0));
  F.last3_net = c.map((_, i) => (g3[i] - r3[i]) / 3);
  const at = (x, i, k = 1) => (i - k >= 0 ? x[i - k] : NAN);
  F.s_ema_trend = c.map((_, i) => (e9[i] > e21[i] && e21[i] > e50[i] ? 1 : e9[i] < e21[i] && e21[i] < e50[i] ? -1 : 0));
  F.s_rsi_bounce = r14.map((v) => (v < 30 ? 1 : v > 70 ? -1 : 0));
  F.s_early_ema_rsi = c.map((_, i) => (e5[i] > e13[i] && r7[i] > 52 ? 1 : e5[i] < e13[i] && r7[i] < 48 ? -1 : 0));
  F.s_bb_bounce = c.map((v, i) => (v <= bbL[i] ? 1 : v >= bbU[i] ? -1 : 0));
  F.s_macd_cross = c.map((_, i) => (macd[i] > msig[i] && at(macd, i) <= at(msig, i) ? 1 : macd[i] < msig[i] && at(macd, i) >= at(msig, i) ? -1 : 0));
  F.s_engulfing = c.map((_, i) => {
    const po = at(o, i), pcc = at(c, i);
    return c[i] > o[i] && pcc < po && c[i] >= po && o[i] <= pcc ? 1 : c[i] < o[i] && pcc > po && c[i] <= po && o[i] >= pcc ? -1 : 0;
  });
  F.s_fvg = c.map((_, i) => (l[i] > at(h, i, 2) ? 1 : h[i] < at(l, i, 2) ? -1 : 0));
  F.s_sr_bounce = c.map((_, i) => (F.dist_swing_l[i] < 0.5 && c[i] > o[i] ? 1 : F.dist_swing_h[i] < 0.5 && c[i] < o[i] ? -1 : 0));
  F.s_stoch_rsi = c.map((_, i) => (stoch[i] < 20 && r14[i] < 35 ? 1 : stoch[i] > 80 && r14[i] > 65 ? -1 : 0));
  F.s_rejection = c.map((_, i) => (F.lower_wick[i] >= 0.6 ? 1 : F.upper_wick[i] >= 0.6 ? -1 : 0));
  F.s_supply_demand = c.map((_, i) => (F.range_pos50[i] < 0.1 ? 1 : F.range_pos50[i] > 0.9 ? -1 : 0));
  F.s_order_block = c.map((_, i) => (at(c, i) < at(o, i) && c[i] > o[i] && body[i] > 1.5 * Math.abs(at(body, i)) ? 1
    : at(c, i) > at(o, i) && c[i] < o[i] && -body[i] > 1.5 * Math.abs(at(body, i)) ? -1 : 0));
  F.s_hammer = c.map((_, i) => (F.lower_wick[i] > 0.5 && Math.abs(F.body_ratio[i]) < 0.35 ? 1
    : F.upper_wick[i] > 0.5 && Math.abs(F.body_ratio[i]) < 0.35 ? -1 : 0));
  F.s_three = c.map((_, i) => (col[i] === 1 && at(col, i) === 1 && at(col, i, 2) === 1 ? 1
    : col[i] === -1 && at(col, i) === -1 && at(col, i, 2) === -1 ? -1 : 0));
  F.s_star = c.map((_, i) => (at(body, i, 2) < 0 && Math.abs(at(body, i)) < 0.3 * Math.abs(at(body, i, 2)) && body[i] > 0 ? 1
    : at(body, i, 2) > 0 && Math.abs(at(body, i)) < 0.3 * Math.abs(at(body, i, 2)) && body[i] < 0 ? -1 : 0));
  const strat = Object.keys(F).filter((k) => k.startsWith("s_")).concat(["supertrend", "sweep", "bos"]);
  F.confluence = c.map((_, i) => strat.reduce((a, k) => a + (Number.isNaN(F[k][i]) ? 0 : F[k][i]), 0));
  F.confluence_active = c.map((_, i) => strat.reduce((a, k) => a + (F[k][i] !== 0 && !Number.isNaN(F[k][i]) ? 1 : 0), 0));
  F.g_raziel = c.map((_, i) => (r14[i] < 30 && c[i] > e14[i] ? 1 : r14[i] > 70 && c[i] < e14[i] ? -1 : 0));
  F.g_smc = F.struct_trend.map(sign);
  F.g_admusab_score = c.map((_, i) => {
    const buy = (c[i] > e9[i]) + (e9[i] > e20[i]) + (r14[i] >= 40 && r14[i] <= 70) + (Math.abs(body[i]) > 0.4 * (h[i] - l[i])) + (c[i] > o[i]);
    const sell = (c[i] < e9[i]) + (e9[i] < e20[i]) + (r14[i] >= 30 && r14[i] <= 60) + (Math.abs(body[i]) > 0.4 * (h[i] - l[i])) + (c[i] < o[i]);
    return buy - sell;
  });
  F.g_topren_vote = c.map((_, i) => sign(e20[i] - e50[i]) + sign(r14[i] - 50) + sign(c[i] - at(c, i, 5)));
  const touched = (cond) => cond.map((_, i) => Math.max(...cond.slice(Math.max(0, i - 2), i + 1)) > 0);
  const tUp = touched(c.map((v, i) => (Math.abs(v - e8[i]) < 0.8 * A[i] || v <= e8[i] ? 1 : 0)));
  const tDn = touched(c.map((v, i) => (Math.abs(v - e8[i]) < 0.8 * A[i] || v >= e8[i] ? 1 : 0)));
  F.g_pullback = c.map((_, i) => (e8[i] > e21[i] && e21[i] > e55[i] && tUp[i] && r14[i] >= 48 && r14[i] <= 60 ? 1
    : e8[i] < e21[i] && e21[i] < e55[i] && tDn[i] && r14[i] >= 40 && r14[i] <= 50 ? -1 : 0));
  F.g_meanrev = c.map((_, i) => (c[i] <= bbL[i] && r14[i] < 32 && c[i] - at(c, i, 5) > 0 ? 1
    : c[i] >= bbU[i] && r14[i] > 68 && c[i] - at(c, i, 5) < 0 ? -1 : 0));
  F.g_mtf_ema = c.map((_, i) => (e20[i] > e100[i] ? 1 : -1));
  const hour = t.map((v) => new Date(v * 1000).getUTCHours());
  const minute = t.map((v) => new Date(v * 1000).getUTCMinutes());
  F.hour_sin = hour.map((v, i) => Math.sin(2 * Math.PI * (v + minute[i] / 60) / 24));
  F.hour_cos = hour.map((v, i) => Math.cos(2 * Math.PI * (v + minute[i] / 60) / 24));
  F.minute_of_hour = minute.map((v) => v / 60);
  F.dow = t.map((v) => (new Date(v * 1000).getUTCDay() + 6) % 7);
  F.is_london = hour.map((v) => (v >= 7 && v < 12 ? 1 : 0));
  F.is_ny = hour.map((v) => (v >= 12 && v < 17 ? 1 : 0));
  F.is_asian = hour.map((v) => (v >= 22 || v < 7 ? 1 : 0));
  F.is_killzone = hour.map((v) => ((v >= 7 && v < 9) || (v >= 13 && v < 15) ? 1 : 0));
  F.is_rollover = hour.map((v) => (v >= 21 && v < 23 ? 1 : 0));
  F.is_crypto = new Array(n).fill(["BTC-USD", "ETH-USD", "SOL-USD"].includes(pair) ? 1 : 0);
  F.is_metal = new Array(n).fill(["XAU/USD", "XAG/USD"].includes(pair) ? 1 : 0);
  F.is_jpy = new Array(n).fill(pair.includes("JPY") ? 1 : 0);
  const names = Object.keys(F);
  return { names, values: c.map((_, i) => names.map((k) => F[k][i])) };
}

// Build a timeframe the feed doesn't sell (10m from 5m, crypto 30m from 15m,
// 4H from 1H) the same way the training data was built, so live candles and
// backtested candles can't drift apart. Buckets are epoch-aligned - a 10m
// candle opens at :00/:10/.../:50 and a 4H at 00/04/08/12/16/20 UTC no matter
// where the source series starts - and a closed bucket is only emitted when
// every sub-candle is present at its exact expected time. Half a candle with
// a fake open is worse than a gap, because the gap is at least honest.
//
// The one exception is the newest bucket, which may be partial: that's the
// still-forming candle, and the pre-alert needs it. It's kept only when it
// starts at the bucket boundary and runs contiguously, and the caller already
// decides closed-versus-forming from the clock, so nothing here can pass a
// partial candle off as closed.
//
// Times may be seconds or milliseconds, as long as subInterval and interval
// use the same unit as candle.t.
export function aggregateCandles(candles, subInterval, interval) {
  if (!candles?.length || interval % subInterval !== 0) return [];
  const k = interval / subInterval;
  const buckets = new Map();
  for (const cd of candles) {
    const b = Math.floor(cd.t / interval) * interval;
    if (!buckets.has(b)) buckets.set(b, []);
    buckets.get(b).push(cd);
  }
  const keys = [...buckets.keys()].sort((a, b) => a - b);
  const out = [];
  keys.forEach((b, idx) => {
    const g = buckets.get(b).sort((x, y) => x.t - y.t);
    const contiguousFromStart = g.every((cd, i) => cd.t === b + i * subInterval);
    const complete = contiguousFromStart && g.length === k;
    const forming = idx === keys.length - 1 && contiguousFromStart && g.length > 0 && g.length < k;
    if (!complete && !forming) return;
    out.push({
      t: b, o: g[0].o, h: Math.max(...g.map((x) => x.h)), l: Math.min(...g.map((x) => x.l)),
      c: g[g.length - 1].c, v: g.reduce((s, x) => s + (x.v || 0), 0),
    });
  });
  return out;
}
