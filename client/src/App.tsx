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

type Resp = ApiResponse<typeof api, "getSignal">;
type MemberKey = ApiResponse<typeof api, "adminListKeys">["keys"][number];
type Data = NonNullable<Resp["data"]>;
type Candle = Data["candles"][number];
type ScanRow = NonNullable<ApiResponse<typeof api, "scanPair">["data"]>;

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
type IntervalId = "1m" | "5m";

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
  return interval === "5m" ? "5 MINUTES" : "1 MINUTE";
}

function strengthWord(strength: string): string {
  return strength === "mazboot" ? "MAZBOOT" : strength === "medium" ? "THEEK" : "KAMZOR";
}

function winPctColor(winPct: number | null): string {
  return winPct == null ? "var(--dim)" : winPct >= 55 ? "var(--buy)" : winPct >= 50 ? "var(--wait)" : "var(--sell)";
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
  const span = max - min || 1;
  min -= span * 0.06;
  max += span * 0.06;
  const y = (p: number) => PAD_T + ((max - p) / (max - min)) * plotH;
  // Agar trade wali candle abhi feed mein nahi aayi (entryPending), us ke liye
  // right side par ek khaali slot rakha jata hai — wahi us candle ki jagah hai.
  const slots = candles.length + (entryPending ? 1 : 0);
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
  const entryIdx = foundEntryIdx >= 0 ? foundEntryIdx : entryPending ? candles.length : formingIdx;
  const showTime = (i: number) => i % 15 === 0 || i === lastClosedIdx || i === formingIdx || i === entryIdx;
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
                textAnchor="middle"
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
                textAnchor="middle"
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
        ★ TRADE = trade wali candle (highlight) · bhari = band candle · khaali = LIVE candle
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
  // Key gate: bot pehle locked khulta hai. Admin key se bot + Settings ke
  // andar Admin Panel khulta hai; member key se sirf bot (apne bandhe hue
  // device par), key management bilkul nahi. Key sirf memory mein rehti
  // hai (refresh = dobara lock); server har signal se pehle key check
  // karta hai, aur admin actions par sirf admin key qabool hoti hai.
  const [role, setRole] = useState<"admin" | "member" | null>(null);
  const [deviceId] = useState<string>(() => getDeviceId());
  const [accessKey, setAccessKey] = useState("");
  const [keyInput, setKeyInput] = useState("");
  const [keyError, setKeyError] = useState<string | null>(null);
  const [checkingKey, setCheckingKey] = useState(false);
  // Referral link: lock screen khulne par dono Quotex links mein se aik
  // random (50/50) pick hota hai — har load par dobara.
  const [referralLink] = useState<string>(
    () => REFERRAL_LINKS[Math.floor(Math.random() * REFERRAL_LINKS.length)] ?? REFERRAL_LINKS[0],
  );
  // UID WhatsApp par bhejne ka link — prefilled message ke saath.
  const waUidLink = `https://wa.me/${WHATSAPP_NUMBER}?text=${encodeURIComponent("Assalam-o-Alaikum, meri Quotex UID: ")}`;
  const [symbol, setSymbol] = useState<SymbolId>("XAU/USD");
  const [interval, setIntervalSel] = useState<IntervalId>("1m");
  // Mode user khud select karta hai: BINARY (CALL/PUT + expiry) ya FOREX
  // (BUY/SELL + Entry/SL/TP/R:R). Mode select kiye baghair Generate/Scan
  // nahi chalta; scan bhi usi mode ke signals dikhata hai.
  const [mode, setMode] = useState<"binary" | "forex" | null>(null);
  const isForex = mode === "forex";
  // Signal sirf tab aata hai jab user Generate Signal dabaye — `active` wo
  // pair/timeframe hai jis ke liye signal generate hua hai. `nonce` har
  // click par badalta hai taake har click par hamesha fresh fetch ho —
  // pehle generate kiye hue pair par wapas click karne se cached purana
  // signal nahi aata.
  const [active, setActive] = useState<{ symbol: SymbolId; interval: IntervalId; nonce: number } | null>(null);
  // SB PAIRS SCAN: saare 21 live pairs ek saath check hote hain (parallel,
  // real progress ke saath), phir ranked list aati hai — BEST SIGNAL sab se
  // upar. Kisi pair par tap karne se wahi pair Step 2/3/4 flow mein khulta hai.
  const [scan, setScan] = useState<{
    running: boolean;
    done: number;
    total: number;
    interval: IntervalId;
    startedAt: number;
    finishedAt: number | null;
    rows: ScanRow[];
    errors: { symbol: string; error: string }[];
  } | null>(null);
  const signalRef = useRef<HTMLElement | null>(null);
  // User ke click (Generate / scan pair tap) ke baad signal card par scroll
  // karne ke liye — taake signal bina dhunde foran nazar aaye.
  const signalScrollPendingRef = useRef(false);
  const [sound, setSound] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [nowTick, setNowTick] = useState(() => Date.now());
  const prevSignalKey = useRef<string>("");
  const audioRef = useRef<AudioContext | null>(null);

  const activeSymbol = active?.symbol;
  const activeInterval = active?.interval;
  const query = useQuery({
    queryKey: ["signal", activeSymbol, activeInterval, active?.nonce],
    queryFn: async () => {
      if (!activeSymbol || !activeInterval) throw new Error("Pehle pair select karke Generate Signal dabao.");
      return api.getSignal({ symbol: activeSymbol, interval: activeInterval, key: accessKey, deviceId });
    },
    enabled: active != null && role != null,
    // AUTO-REFRESH BAND: ek baar signal ban jaye to bot khud agla signal
    // NAHI banata — na polling, na candle boundary, na tab focus par.
    // Naya signal SIRF user ke click par banta hai (Generate Signal /
    // SB Pairs Scan dobara dabane par). Countdown sirf usi signal ka
    // timer hai, wo chalta rehta hai.
    staleTime: Infinity,
    gcTime: Infinity,
    refetchOnMount: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });

  const selectionChanged = active != null && (active.symbol !== symbol || active.interval !== interval);
  const resp = query.data;
  const data: Data | null = resp?.ok && !selectionChanged ? resp.data : null;
  const generating = active != null && query.isPending;

  // 1s ticker for the countdown.
  useEffect(() => {
    const id = window.setInterval(() => setNowTick(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  // Visit counter: lock screen khulne par aik dafa. Server aik device ki
  // aik PKT din mein sirf aik visit ginta hai. Fire-and-forget — fail ho
  // to bhi UI ko kuch nahi hota, kuch dikhaya nahi jata.
  useEffect(() => {
    api.trackVisit({ deviceId }).catch(() => {});
  }, [deviceId]);

  // Beep on a NEW signal candle (only when the user turned sound on).
  useEffect(() => {
    if (!data) return;
    const key = `${data.symbol}|${data.interval}|${data.signal.candleTime}|${data.signal.direction}`;
    if (prevSignalKey.current && prevSignalKey.current !== key && sound) {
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
        /* sound is optional */
      }
    }
    prevSignalKey.current = key;
  }, [data, sound]);

  const dir = data?.signal.direction ?? "BUY";
  const dirColor = dir === "BUY" ? "var(--buy)" : "var(--sell)";
  const dirWord = isForex ? dir : dir === "BUY" ? "CALL" : "PUT";
  const upDownWord = dir === "BUY" ? "UP" : "DOWN";
  const dirArrow = dir === "BUY" ? "↑" : "↓";
  const strength = data?.signal.strength ?? "kamzor";
  const strengthLabel = strength === "mazboot" ? "MAZBOOT" : strength === "medium" ? "THEEK" : "KAMZOR";
  const strengthColor = strength === "mazboot" ? "var(--accent)" : strength === "medium" ? "var(--wait)" : "var(--sell)";
  const dec = data?.priceDecimals ?? 5;
  const cur = data?.kind === "crypto" ? "$" : "";
  const dZone = data?.zones.demand[0] ?? null;
  const sZone = data?.zones.supply[0] ?? null;
  const winPct = data?.backtest.winPct ?? null;
  const winColor =
    winPct == null ? "var(--dim)" : winPct >= 55 ? "var(--buy)" : winPct >= 50 ? "var(--wait)" : "var(--sell)";

  // Countdown runs off the wall-clock candle boundary (candles are
  // epoch-aligned), so the digits, the ring and the bar always agree.
  const intervalMs = data ? data.intervalSec * 1000 : 0;
  const boundary = intervalMs > 0 ? (Math.floor(nowTick / intervalMs) + 1) * intervalMs : 0;
  const remainingMs = data && boundary > 0 ? Math.max(0, boundary - nowTick) : 0;
  const remSec = Math.floor(remainingMs / 1000);
  const countdown = `${String(Math.floor(remSec / 60)).padStart(2, "0")}:${String(remSec % 60).padStart(2, "0")}`;
  const progress = data && intervalMs > 0 ? Math.max(0, Math.min(1, 1 - remainingMs / intervalMs)) : 0;

  // Step 3 — trade wali candle ki timing. Entry candle entryAt par khulti hai
  // aur nextCandleAt par band hoti hai (expiry). Countdown entry time tak
  // chalti hai: jab tak entry time nahi aata WAIT, us ke baad LAGAO.
  const entryMs = data ? Date.parse(data.entryAt) : 0;
  const nextCandleMs = data ? Date.parse(data.nextCandleAt) : 0;
  const msToEntry = data ? entryMs - nowTick : 0;
  const entryCountdownSec = Math.max(0, Math.floor(msToEntry / 1000));
  const entryCountdown = `${String(Math.floor(entryCountdownSec / 60)).padStart(2, "0")}:${String(entryCountdownSec % 60).padStart(2, "0")}`;
  const entryReached = data != null && !data.stale && msToEntry <= 0 && nowTick < nextCandleMs;
  const entryPassed = data != null && nowTick >= nextCandleMs;
  // Trade candle band ho jaye to ring wahi ruk jati hai (agli candle ka
  // countdown nahi dikhta — agla signal sirf user ke click par banega).
  const ringProgress = entryPassed ? 1 : progress;
  const entryInChart = data != null && data.candles.some((c) => c.t === entryMs);
  const lastChartCandle = data?.candles[data.candles.length - 1] ?? null;
  const entryPending =
    data != null && !data.stale && !entryInChart && lastChartCandle != null && entryMs > lastChartCandle.t;
  const plainSentence = data
    ? isForex
      ? dir === "BUY"
        ? "Is ka matlab hai: price UPAR jane ki umeed hai — BUY entry lo, Stop Loss neeche aur Take Profit upar rakho (neeche plan diya hai)."
        : "Is ka matlab hai: price NEECHE jane ki umeed hai — SELL entry lo, Stop Loss upar aur Take Profit neeche rakho (neeche plan diya hai)."
      : dir === "BUY"
        ? `Is ka matlab hai: is candle mein price UPAR jane ki umeed hai — is liye CALL (UP) ki binary trade lagani hai, expiry ${expiryLabel(data.interval)}.`
        : `Is ka matlab hai: is candle mein price NEECHE jane ki umeed hai — is liye PUT (DOWN) ki binary trade lagani hai, expiry ${expiryLabel(data.interval)}.`
    : "";

  // Candle boundary par auto-refetch NAHI hota — signal waisa hi rehta hai
  // jab tak user khud dobara Generate / Scan na dabaye. Sirf countdown
  // (1s ticker) chalta hai, jo usi signal ka timer hai.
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
        // Generic error: ye nahi bataya jata ke key ghalat thi, revoke thi,
        // ya kisi aur device se bandhi hai.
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
    setKeyError(null);
  };

  const generate = () => {
    signalScrollPendingRef.current = true;
    // Har click = naya nonce = hamesha fresh signal fetch, chahe wahi pair
    // pehle bhi generate ho chuka ho. Click ke baghair kabhi fetch nahi.
    setActive({ symbol, interval, nonce: Date.now() });
  };

  // Saare pairs ka scan: 4 pairs ek saath parallel check hote hain, har pair
  // ke fresh live data par wahi multi-strategy scanner (server-side, band
  // candles par). Progress asal count hai — jitne pairs ho gaye, utna number.
  const runScan = async () => {
    if (scan?.running) return;
    const scanInterval = interval;
    setActive(null);
    const rows: ScanRow[] = [];
    const errors: { symbol: string; error: string }[] = [];
    let done = 0;
    let idx = 0;
    const startedAt = Date.now();
    const total = ALL_PAIRS.length;
    setScan({ running: true, done: 0, total, interval: scanInterval, startedAt, finishedAt: null, rows: [], errors: [] });
    const worker = async () => {
      while (idx < ALL_PAIRS.length) {
        const pair = ALL_PAIRS[idx++];
        if (!pair) break;
        try {
          const res = await api.scanPair({ symbol: pair, interval: scanInterval, key: accessKey, deviceId });
          if (res.ok && res.data) rows.push(res.data);
          else errors.push({ symbol: pair, error: res.error ?? "Data nahi mila" });
        } catch {
          errors.push({ symbol: pair, error: "Data load nahi hua" });
        }
        done++;
        setScan({
          running: true,
          done,
          total,
          interval: scanInterval,
          startedAt,
          finishedAt: null,
          rows: [...rows],
          errors: [...errors],
        });
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
    setScan({
      running: false,
      done,
      total,
      interval: scanInterval,
      startedAt,
      finishedAt: Date.now(),
      rows: [...rows],
      errors: [...errors],
    });
  };

  // Ranking: market band (stale) pairs sab se neeche, phir sab se zyada
  // strategies, phir behtareen backtest Win% — pehla wala BEST SIGNAL hai.
  const rankedScan: ScanRow[] = scan
    ? [...scan.rows].sort((a, b) => {
        if (a.stale !== b.stale) return a.stale ? 1 : -1;
        if (b.strategyCount !== a.strategyCount) return b.strategyCount - a.strategyCount;
        const aw = a.backtest.winPct ?? -1;
        const bw = b.backtest.winPct ?? -1;
        if (bw !== aw) return bw - aw;
        if (b.htfAgree !== a.htfAgree) return b.htfAgree - a.htfAgree;
        return b.backtest.total - a.backtest.total;
      })
    : [];
  const bestScan = rankedScan[0] ?? null;

  const openScanPair = (row: ScanRow) => {
    const pair = row.symbol as SymbolId;
    const iv = row.interval as IntervalId;
    setSymbol(pair);
    setIntervalSel(iv);
    signalScrollPendingRef.current = true;
    setActive({ symbol: pair, interval: iv, nonce: Date.now() });
  };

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

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <main className="mx-auto w-full max-w-xl px-4 pb-10">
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

        {/* STEP 1 — compact controls: mode + pair + timeframe + buttons.
            Signal card is ke FORAN neeche aata hai (pehli screen par),
            chart aur "Aur tafseel" us ke neeche — zyada scroll na pare. */}
        <section aria-label="Step 1 — pair aur timeframe choose karo" className="gold-card mt-3 rounded-[var(--radius)] bg-[var(--surface)] p-4 sm:p-5">
          <h1 className="font-display text-center text-xl font-bold" style={{ color: "var(--gold-bright)" }}>
            AZAN TRADES BOT
            <span className="ml-2 align-middle text-[11px] font-medium uppercase tracking-[0.2em] text-[var(--dim)]">
              Binary / Forex
            </span>
          </h1>
          <p className="mt-1 text-center text-xs leading-relaxed text-[var(--dim)]">
            Step 1 — Mode, pair aur timeframe choose karke signal generate karo. Signal foran neeche aayega.
          </p>

          {/* Mode selector — sab se pehle, do bade saaf buttons */}
          <div className="mt-3">
            <span className="gold-label text-sm">Mode Select Karo</span>
            <div className="mt-2 grid grid-cols-2 gap-3" role="group" aria-label="Mode select karo — Binary ya Forex">
              <button
                onClick={() => setMode("binary")}
                aria-pressed={mode === "binary"}
                className="rounded-xl border-2 px-3 py-2.5 text-left"
                style={{
                  borderColor: mode === "binary" ? "var(--gold)" : "var(--border)",
                  background: mode === "binary" ? "var(--surface-2)" : "transparent",
                  boxShadow: mode === "binary" ? "0 0 0 1px rgba(245,197,24,0.3)" : undefined,
                }}
              >
                <span className="font-display block text-lg font-bold" style={{ color: mode === "binary" ? "var(--gold-bright)" : "var(--text)" }}>
                  BINARY
                </span>
                <span className="mt-0.5 block text-xs leading-relaxed text-[var(--dim)]">
                  CALL / PUT · expiry 1m / 5m · agli candle par trade
                </span>
              </button>
              <button
                onClick={() => setMode("forex")}
                aria-pressed={mode === "forex"}
                className="rounded-xl border-2 px-3 py-2.5 text-left"
                style={{
                  borderColor: mode === "forex" ? "var(--gold)" : "var(--border)",
                  background: mode === "forex" ? "var(--surface-2)" : "transparent",
                  boxShadow: mode === "forex" ? "0 0 0 1px rgba(245,197,24,0.3)" : undefined,
                }}
              >
                <span className="font-display block text-lg font-bold" style={{ color: mode === "forex" ? "var(--gold-bright)" : "var(--text)" }}>
                  FOREX
                </span>
                <span className="mt-0.5 block text-xs leading-relaxed text-[var(--dim)]">
                  BUY / SELL · Entry · SL · TP · R:R 1:2
                </span>
              </button>
            </div>
            {!mode && (
              <p className="mt-2 text-center text-sm font-medium" style={{ color: "var(--wait)" }}>
                Pehle BINARY ya FOREX mode select karo — phir hi signal generate hoga.
              </p>
            )}
          </div>

          <div className="mt-3 grid grid-cols-[1.35fr_1fr] gap-3">
          <div className="relative min-w-0">
            <label htmlFor="pair-select" className="gold-label text-sm">
              Select Pair (Live)
            </label>
            <select
              id="pair-select"
              aria-label="Pair select karo — live pairs"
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

          <div className="relative min-w-0">
            <label htmlFor="timeframe-select" className="gold-label text-sm">
              {isForex ? "Timeframe" : "Expiry"}
            </label>
            <select
              id="timeframe-select"
              aria-label="Timeframe select karo"
              value={interval}
              onChange={(e) => setIntervalSel(e.target.value as IntervalId)}
              className="dark-select mt-2 font-mono"
            >
              <option value="1m">1 MINUTE</option>
              <option value="5m">5 MINUTES</option>
            </select>
            <span className="pointer-events-none absolute bottom-3.5 right-4 text-[var(--gold)]" aria-hidden="true">▾</span>
          </div>
          </div>
          <p className="mt-2 text-xs text-[var(--dim)]">
            {isForex
              ? "Entry, SL aur TP ATR(14) aur Support/Resistance se niklen ge. Signal sirf band (closed) candle par banta hai."
              : "Expiry = timeframe. Entry agli candle ke open par, expiry usi candle ke close par. Signal sirf band (closed) candle par banta hai."}
          </p>

          <div className="mt-3 grid grid-cols-2 gap-3">
            <button
              onClick={generate}
              disabled={!mode || generating || scan?.running}
              className="font-display rounded-xl bg-[var(--accent)] px-2 py-3.5 text-base font-bold leading-tight tracking-wide text-[var(--on-accent)] disabled:opacity-60 sm:text-lg"
            >
              {generating ? "ANALYZING…" : selectionChanged || !active ? "GENERATE SIGNAL" : "GENERATE SIGNAL ↻"}
            </button>
            <button
              onClick={() => void runScan()}
              disabled={!mode || generating || scan?.running}
              className="font-display rounded-xl border-2 border-[var(--gold)] bg-[var(--surface-2)] px-2 py-3.5 text-base font-bold leading-tight tracking-wide disabled:opacity-60 sm:text-lg"
              style={{ color: "var(--gold-bright)" }}
            >
              {scan?.running ? `SCAN HO RAHA HAI… ${scan.done}/${scan.total}` : "SB PAIRS SCAN KARO"}
            </button>
          </div>
          {selectionChanged && (
            <p className="mt-2 text-center text-sm" style={{ color: "var(--wait)" }}>
              Selection badal gayi hai ({pairLabel(symbol)} · {interval}) — naya signal lene ke liye GENERATE SIGNAL dabao.
            </p>
          )}
          <p className="mt-2 text-center text-xs leading-relaxed text-[var(--dim)]">
            Signal foran in buttons ke neeche aayega aur <strong className="text-[var(--text)]">khud nahi badlega</strong> —
            agla signal sirf tumhare click par banega. Scan saare {ALL_PAIRS.length} live pairs check karke sab se
            mazboot signal upar layega.
          </p>
          {scan?.running && (
            <div className="mt-3" role="status" aria-live="polite">
              <div className="h-2.5 overflow-hidden rounded-full bg-[var(--border)]">
                <div
                  className="h-full rounded-full bg-[var(--accent)] transition-all duration-300"
                  style={{ width: `${(scan.done / scan.total) * 100}%` }}
                />
              </div>
              <p className="mt-2 text-center font-mono text-sm font-semibold" style={{ color: "var(--gold-bright)" }}>
                {scan.done}/{scan.total} pairs check ho gaye...
              </p>
              <p className="mt-1 text-center text-xs text-[var(--dim)]">
                Har pair par saari strategies (rejection checks ke saath) band candles par chal rahi hain — scan poora honay par ranked list aayegi.
              </p>
            </div>
          )}

          {/* Dashed result box — signal se pehle / analysis ke dauran */}
          {!data && (!scan || generating) && (
            <div className="mt-3 flex min-h-20 flex-col items-center justify-center rounded-xl border-2 border-dashed border-[var(--gold-dim)] px-4 py-4 text-center">
              <p className="font-display text-lg font-bold tracking-wide" style={{ color: "var(--gold-bright)" }}>
                ANALYZING CHART DATA...
              </p>
              <p className="mt-1.5 text-xs leading-relaxed text-[var(--dim)]">
                {generating
                  ? "Live candles load karke analysis ho raha hai, chand seconds lagein ge — signal foran neeche aayega."
                  : "GENERATE SIGNAL dabate hi signal yahin foran neeche aayega (Step 2), us ke neeche trade wali candle (Step 3) aur chart (Step 4)."}
              </p>
            </div>
          )}

        </section>

        {/* Error state */}
        {active && !generating && !selectionChanged && !data && (
          <div className="gold-card mt-4 rounded-[var(--radius)] bg-[var(--surface)] p-8 text-center">
            <p className="font-medium">Data load nahi hua</p>
            <p className="mt-1 text-sm text-[var(--dim)]">
              {resp && !resp.ok ? resp.error : "Internet ya server ka masla hai."}
            </p>
            <button
              onClick={() => query.refetch()}
              className="mt-4 rounded-full bg-[var(--accent)] px-5 py-2 font-bold text-[var(--on-accent)]"
            >
              Dobara try karo
            </button>
          </div>
        )}

        {data && (
          <>
            {data.stale && (
              <p className="mt-3 rounded-[var(--radius)] border px-3 py-2 text-sm" style={{ borderColor: "var(--wait)", color: "var(--wait)" }}>
                ⚠ Market abhi band lag raha hai (forex weekend par band hota hai) — nayi candles nahi aa rahi, is liye
                ye signal aakhri available candles par bana hai. Market khulte hi Generate Signal dobara dabana.
              </p>
            )}

            {/* STEP 2 — signal hero */}
            <section
              ref={signalRef}
              aria-label="Step 2 — signal"
              className="mt-3 scroll-mt-3 overflow-hidden rounded-[var(--radius)] border-2 bg-[var(--surface)]"
              style={{ borderColor: dirColor }}
            >
              <div className="p-5 sm:p-6">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="font-display text-lg font-bold" style={{ color: "var(--gold-bright)" }}>
                    <span className="mr-2 inline-flex h-7 w-7 items-center justify-center rounded-full font-mono text-sm font-bold text-white" style={{ background: dirColor }}>2</span>
                    Step 2 — {isForex ? "Forex" : "Binary"} Signal: {dirWord} ({upDownWord})
                  </h2>
                  <span className="font-mono text-xs text-[var(--dim)]">🕐 signal candle {fmtClock(data.signal.candleTime)}</span>
                </div>
                <div className="mt-2 flex flex-wrap items-baseline gap-x-3 gap-y-1 text-sm text-[var(--dim)]">
                  <span className="font-display text-base font-bold text-[var(--text)]">{pairLabel(data.symbol)}</span>
                  <span className="font-mono font-semibold text-[var(--text)]">
                    {cur}
                    {fmtPrice(data.livePrice, dec)}
                  </span>
                  <span className="font-mono" style={{ color: data.changePct >= 0 ? "var(--buy)" : "var(--sell)" }}>
                    {data.changePct >= 0 ? "▲" : "▼"} {Math.abs(data.changePct).toFixed(2)}%
                  </span>
                  <span className="flex items-center gap-1.5 text-xs">
                    <span className="signal-dot inline-block h-2 w-2 rounded-full" style={{ background: "var(--buy)" }} />
                    LIVE · {data.source}
                  </span>
                </div>

                <div className="mt-3 flex flex-col items-center text-center">
                  <SignalRing progress={ringProgress} color={dirColor} arrow={dirArrow} />
                  <div className="font-display mt-2 text-6xl font-bold leading-none" style={{ color: dirColor }}>
                    {dirWord}
                  </div>
                  <div
                    className="mt-2 rounded-full px-3 py-1 text-sm font-bold uppercase tracking-wide text-white"
                    style={{ background: dirColor }}
                  >
                    {upDownWord} {dirArrow}
                    {isForex ? ` · R:R 1:${data.forexPlan.rr}` : ` · Expiry ${expiryLabel(data.interval)}`}
                  </div>
                  <p className="mt-3 max-w-md text-base font-medium leading-relaxed">{plainSentence}</p>
                  <div className="mt-2 font-mono text-sm text-[var(--dim)]">
                    {pairLabel(data.symbol)} ·{" "}
                    {isForex ? `${data.interval} timeframe` : `expiry ${expiryLabel(data.interval)}`} · Backtest Win{" "}
                    <span className="font-semibold" style={{ color: winColor }}>
                      {winPct != null ? `${winPct}%` : "—"}
                    </span>
                  </div>

                  {/* Strength — koi fake confidence % nahi; taqat = kitni strategies mili */}
                  <div className="mt-3 w-full max-w-md">
                    <div className="flex items-center justify-between text-sm">
                      <span className="text-[var(--dim)]">Signal taqat:</span>
                      <span className="font-display font-bold" style={{ color: strengthColor }}>
                        {strengthLabel}
                        <span className="ml-2 font-mono text-xs font-medium text-[var(--dim)]">
                          {data.signal.strategyCount} {data.signal.strategyCount === 1 ? "strategy" : "strategies"} ·
                          bare timeframe {data.signal.htfAgree}/{data.signal.htfTotal} agree
                        </span>
                      </span>
                    </div>
                    <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-[var(--border)]">
                      <div
                        className="h-full rounded-full"
                        style={{ width: `${(Math.min(data.signal.strategyCount, 3) / 3) * 100}%`, background: strengthColor }}
                      />
                    </div>
                    <p className="mt-2 text-sm leading-relaxed">
                      Signal <strong style={{ color: strengthColor }}>{data.signal.strategyCount} strategies</strong>{" "}
                      ke milne se bana hai. Konsi strategies mili, ye neeche "Aur tafseel" mein dikhega.
                    </p>
                    {strength === "kamzor" && (
                      <p className="mt-1.5 text-xs leading-relaxed" style={{ color: "var(--wait)" }}>
                        ⚠ Ye signal KAMZOR hai — sirf 1 strategy mili hai (1 = kamzor, 2 = theek, 3 ya zyada =
                        mazboot). Trade lena hai to bohot chhota risk lo, ya mazboot signal ka wait karo.
                      </p>
                    )}
                    {winPct != null && winPct < 55 && (
                      <p className="mt-1.5 text-xs leading-relaxed" style={{ color: "var(--wait)" }}>
                        ⚠ Is pair/timeframe ka apna backtest Win {winPct}% hai (55% se kam) — is par signal zyada
                        bharosemand nahi. Dusra pair ya timeframe bhi check karo.
                      </p>
                    )}
                  </div>

                  {isForex && (
                    <div className="gold-card mt-4 w-full max-w-md rounded-[var(--radius)] bg-[var(--surface-2)] px-4 py-3 text-left">
                      <div className="gold-label text-center text-xs">Forex Trade Plan</div>
                      <div className="mt-2.5 grid grid-cols-3 gap-2 text-center">
                        <div>
                          <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--dim)]">Entry</div>
                          <div className="mt-0.5 font-mono text-base font-bold">
                            {cur}
                            {fmtPrice(data.forexPlan.entry, dec)}
                          </div>
                        </div>
                        <div>
                          <div className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: "var(--sell)" }}>
                            Stop Loss
                          </div>
                          <div className="mt-0.5 font-mono text-base font-bold" style={{ color: "var(--sell)" }}>
                            {cur}
                            {fmtPrice(data.forexPlan.stopLoss, dec)}
                          </div>
                          <div className="text-[11px] text-[var(--dim)]">{data.forexPlan.slPips} pips</div>
                        </div>
                        <div>
                          <div className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: "var(--buy)" }}>
                            Take Profit
                          </div>
                          <div className="mt-0.5 font-mono text-base font-bold" style={{ color: "var(--buy)" }}>
                            {cur}
                            {fmtPrice(data.forexPlan.takeProfit, dec)}
                          </div>
                          <div className="text-[11px] text-[var(--dim)]">{data.forexPlan.tpPips} pips</div>
                        </div>
                      </div>
                      <div className="mt-2.5 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-sm">
                        <span className="font-display font-bold" style={{ color: "var(--gold-bright)" }}>
                          R:R 1:{data.forexPlan.rr}
                        </span>
                        <span className="text-xs text-[var(--dim)]">
                          SL: {data.forexPlan.slBasis} · TP: {data.forexPlan.tpBasis} · ATR(14){" "}
                          {fmtPrice(data.forexPlan.atr, dec)}
                        </span>
                      </div>
                    </div>
                  )}
                  <div className="mt-3 text-sm">
                    Entry price:{" "}
                    <span className="font-mono font-semibold">
                      {cur}
                      {fmtPrice(data.signal.entryPrice, dec)}
                    </span>
                    <span className="text-[var(--dim)]"> · Backtest: {data.backtest.wins} WIN / {data.backtest.losses} LOSS ({data.backtest.total} signals)</span>
                  </div>
                  {!data.stale && (
                    <div
                      className="mt-4 w-full max-w-md rounded-[var(--radius)] border-2 px-4 py-3"
                      style={{ borderColor: entryReached ? dirColor : "var(--wait)" }}
                      role="status"
                    >
                      <div className="font-display text-xl font-bold leading-snug">
                        Trade is candle par lo: {fmtClock(data.entryAt)} wali candle · {dirWord} ({upDownWord})
                        {isForex
                          ? ` · SL ${fmtPrice(data.forexPlan.stopLoss, dec)} · TP ${fmtPrice(data.forexPlan.takeProfit, dec)}`
                          : ` · expiry ${expiryLabel(data.interval)}`}
                      </div>
                      <div className="mt-1 text-sm font-medium">
                        {entryPassed ? (
                          <>Ye candle band ho gayi — agla signal lene ke liye dobara GENERATE SIGNAL dabao.</>
                        ) : entryReached ? (
                          <span style={{ color: dirColor }}>LAGAO — ABHI. Yehi candle chal rahi hai.</span>
                        ) : (
                          <>
                            Abhi wait karo — candle khulne wali hai.{" "}
                            <span className="font-mono font-bold">{entryCountdown}</span> ({entryCountdownSec} seconds)
                            baad khulegi.
                          </>
                        )}
                      </div>
                    </div>
                  )}
                  <p className="mt-2 text-xs leading-relaxed text-[var(--dim)]">
                    Ye signal yahin rahega — khud nahi badlega. Agla signal sirf GENERATE SIGNAL (ya Scan) dobara
                    dabane par banega. Neeche Step 3 mein yehi candle aur bara saaf dikhegi, Step 4 ke chart par ★
                    TRADE highlight ke saath.
                  </p>
                </div>
              </div>
            </section>

            {/* STEP 3 — trade wali candle (signal se bilkul alag panel) */}
            <section
              aria-label="Step 3 — is candle par trade lagao"
              className="mt-4 rounded-[var(--radius)] border-2 p-5 sm:p-6"
              style={{
                borderColor: entryReached ? dirColor : "var(--wait)",
                background: entryReached ? "var(--surface-2)" : "var(--surface)",
              }}
            >
              <h2 className="font-display text-lg font-bold" style={{ color: "var(--gold-bright)" }}>
                <span
                  className="mr-2 inline-flex h-7 w-7 items-center justify-center rounded-full font-mono text-sm font-bold text-white"
                  style={{ background: entryReached ? dirColor : "var(--wait)" }}
                >
                  3
                </span>
                Step 3 — Is candle par {isForex ? "forex entry" : "binary trade"} lagao
              </h2>
              <p className="mt-2 text-sm leading-relaxed text-[var(--dim)]">
                Baqi saari candles ko bhool jao. Trade <strong className="text-[var(--text)]">sirf is ek candle</strong> par
                lagani hai — jo neeche diye gaye time par khuli hai. Step 4 ke chart par yehi candle{" "}
                <strong className="text-[var(--text)]">★ TRADE</strong> highlight ke saath dikhegi.
              </p>

              {data.stale ? (
                <p className="mt-4 text-base leading-relaxed">
                  Market band hai — trade wali candle abhi nahi di ja sakti. Market khulte hi Step 1 se naya signal
                  generate karna, candle ka time yahin aayega.
                </p>
              ) : (
                <>
                  <div className="mt-4 text-center">
                    <div className="text-[11px] font-medium uppercase tracking-wider text-[var(--dim)]">
                      Trade wali candle is time par khuli
                    </div>
                    <div className="font-display mt-1 text-4xl font-bold leading-none sm:text-5xl" style={{ color: dirColor }}>
                      {fmtClock(data.entryAt)}
                    </div>
                    <div className="mt-2 font-mono text-sm text-[var(--dim)]">
                      {pairLabel(data.symbol)} · {dirWord} ({upDownWord}) ·{" "}
                      {isForex
                        ? `Entry ${fmtPrice(data.forexPlan.entry, dec)} · SL ${fmtPrice(data.forexPlan.stopLoss, dec)} (${data.forexPlan.slPips} pips) · TP ${fmtPrice(data.forexPlan.takeProfit, dec)} (${data.forexPlan.tpPips} pips) · R:R 1:${data.forexPlan.rr}`
                        : `expiry ${expiryLabel(data.interval)} · entry ${fmtClock(data.entryAt)} par, band hogi ${fmtClock(data.nextCandleAt)} par`}
                    </div>
                  </div>

                  <div
                    className="mt-4 rounded-[var(--radius)] px-4 py-4 text-center"
                    style={{ background: entryReached ? dirColor : "var(--border)" }}
                    role="status"
                    aria-live="polite"
                  >
                    {entryPassed ? (
                      <>
                        <div className="font-display text-2xl font-bold text-[var(--text)]">
                          Ye candle band ho gayi — agla signal lene ke liye dobara GENERATE SIGNAL dabao
                        </div>
                        <p className="mt-1 text-sm leading-relaxed">
                          Agla signal khud nahi banega. Jab chaho, upar GENERATE SIGNAL (ya SB PAIRS SCAN) dobara
                          dabao — tab hi naya signal aur nayi trade wali candle aayegi.
                        </p>
                      </>
                    ) : entryReached ? (
                      <>
                        <div className="font-display flex items-center justify-center gap-2 text-3xl font-bold text-white">
                          <span className="signal-dot inline-block h-3.5 w-3.5 rounded-full bg-white" />
                          LAGAO — ABHI
                        </div>
                        <p className="mt-1 text-sm font-medium leading-relaxed text-white">
                          Entry time aa gaya hai. Apne broker par isi candle par{" "}
                          <strong>
                            {dirWord} ({upDownWord})
                          </strong>{" "}
                          lagao
                          {isForex
                            ? `, SL ${fmtPrice(data.forexPlan.stopLoss, dec)} aur TP ${fmtPrice(data.forexPlan.takeProfit, dec)} rakho —`
                            : `, expiry ${expiryLabel(data.interval)} rakho —`}
                          {isForex
                            ? "trade SL ya TP hit honay par band hogi."
                            : `trade ${fmtClock(data.nextCandleAt)} par band hogi.`}{" "}
                          Is candle ke band honay mein <span className="font-mono font-bold">{countdown}</span> baki
                          hain.
                        </p>
                      </>
                    ) : (
                      <>
                        <div className="font-display text-3xl font-bold text-[var(--text)]">Abhi wait karo — candle khulne wali hai</div>
                        <p className="mt-1 text-sm leading-relaxed">
                          Trade wali candle <strong>{fmtClock(data.entryAt)}</strong> par khulegi —{" "}
                          <span className="font-mono text-lg font-bold text-[var(--text)]">{entryCountdown}</span> (
                          {entryCountdownSec} seconds) baad. Countdown zero hotay hi yahan bara{" "}
                          <strong>LAGAO — ABHI</strong> likha aayega, tab hi trade lagana.
                        </p>
                      </>
                    )}
                  </div>
                  <p className="mt-2 text-center text-xs text-[var(--dim)]">Times tumhari phone ki clock ke hisaab se hain.</p>
                </>
              )}
            </section>

            {/* STEP 4 — bot ka apna chart, trade wali candle highlight ke saath */}
            <section aria-label="Step 4 — chart par trade wali candle dekho" className="gold-card mt-4 rounded-[var(--radius)] bg-[var(--surface)] p-3 sm:p-4">
              <h2 className="font-display px-1 text-lg font-bold">
                <span className="mr-2 inline-flex h-7 w-7 items-center justify-center rounded-full bg-[var(--accent)] font-mono text-sm font-bold text-[var(--on-accent)]">4</span>
                Step 4 — Chart par wahi candle dekho
              </h2>
              <p className="mb-2 mt-2 px-1 text-sm leading-relaxed text-[var(--dim)]">
                {entryPassed && !data.stale ? (
                  <>
                    Trade wali candle (<strong className="text-[var(--text)]">{fmtTime(data.entryAt)}</strong>) band ho
                    chuki hai — chart isi signal ke waqt ka hai aur khud update nahi hoga. Naya signal aur naya chart
                    lene ke liye dobara <strong className="text-[var(--text)]">GENERATE SIGNAL</strong> dabao.
                  </>
                ) : entryInChart && !data.stale ? (
                  <>
                    Chart par sab se right side <strong className="text-[var(--text)]">★ TRADE highlight wali candle</strong>{" "}
                    hi Step 3 wali candle hai — <strong className="text-[var(--text)]">{fmtTime(data.entryAt)}</strong> par
                    khuli, abhi chal rahi hai, band honay mein{" "}
                    <span className="font-mono font-semibold text-[var(--text)]">{countdown}</span> baki. Us ke left wali
                    saari candles band ho chuki hain — un par trade nahi lagani. Signal{" "}
                    {fmtTime(data.signal.candleTime)} wali band candle par bana hai, is liye wo badlega nahi.
                  </>
                ) : data.stale ? (
                  <>Chart ki saari candles band ho chuki hain — market band hai, nayi trade wali candle nahi ban rahi.</>
                ) : (
                  <>
                    Step 3 wali candle (<strong className="text-[var(--text)]">{fmtTime(data.entryAt)}</strong>) abhi bani
                    nahi hai — chart ke sab se right side par{" "}
                    <strong className="text-[var(--text)]">khaali highlight wali jagah</strong> hi us candle ki jagah hai.
                    Candle khulte hi Step 3 mein <strong className="text-[var(--text)]">LAGAO</strong> aa jayega; chart
                    isi signal ke waqt ka hai, khud update nahi hoga. Us ke left wali saari candles band ho chuki hain —
                    un par trade nahi lagani.
                  </>
                )}
              </p>
              <Chart
                candles={data.candles}
                emaFast={data.emaFast}
                emaSlow={data.emaSlow}
                supports={data.supports}
                resistances={data.resistances}
                zones={data.zones}
                livePrice={data.livePrice}
                hasForming={data.hasForming}
                decimals={dec}
                entryTimeMs={entryMs}
                dirColor={dirColor}
                entryPending={entryPending}
              />
              <p className="mt-1 px-1 text-xs text-[var(--dim)]">
                Ye bot ka apna chart hai — bot ki apni candles, zones aur S/R ke saath. Green band = Buyer Zone (Demand) ·
                Red band = Seller Zone (Supply) · Red line = Resistance · Green line = Support.
              </p>
            </section>

            {/* Aur tafseel — zones, analysis, backtest, log, guide: band (collapsed) */}
            <details className="gold-card mt-4 rounded-[var(--radius)] bg-[var(--surface)]">
              <summary className="cursor-pointer px-4 py-3.5 font-display text-base font-bold" style={{ color: "var(--gold-bright)" }}>
                Aur tafseel — zones, analysis, backtest, signal log
                <span className="ml-2 text-xs font-normal text-[var(--dim)]">(kholo ge tab hi dikhegi — trade ke liye Step 1–4 hi kaafi hain)</span>
              </summary>
              <div className="border-t border-[var(--border)] px-3 pb-3 sm:px-4 sm:pb-4">

            {/* Buyer / Seller zones — Supply & Demand */}
            <section aria-label="Buyer seller zones" className="mt-4 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4">
              <h2 className="font-display text-base font-semibold">Buyer / Seller Zones — Supply &amp; Demand</h2>
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                <div className="rounded-[var(--radius)] border px-3.5 py-3" style={{ borderColor: "var(--buy)" }}>
                  <div className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: "var(--buy)" }}>
                    Buyer Zone · Demand (neeche)
                  </div>
                  {dZone ? (
                    <>
                      <div className="mt-1 font-mono text-base font-semibold">
                        {cur}
                        {fmtPrice(dZone.bottom, dec)} – {cur}
                        {fmtPrice(dZone.top, dec)}
                      </div>
                      <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">
                        {data.priceZone === "demand"
                          ? "Price abhi isi zone ke ANDAR hai — yahan buyers active hote hain, BUY signal ko support milta hai."
                          : `Price is zone se ${(((data.livePrice - dZone.top) / data.livePrice) * 100).toFixed(2)}% upar hai. Price yahan aaye to buyers ke active honay ki umeed hoti hai.`}
                      </p>
                    </>
                  ) : (
                    <p className="mt-1 text-xs text-[var(--dim)]">Price ke neeche koi demand zone nahi mila.</p>
                  )}
                </div>
                <div className="rounded-[var(--radius)] border px-3.5 py-3" style={{ borderColor: "var(--sell)" }}>
                  <div className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: "var(--sell)" }}>
                    Seller Zone · Supply (upar)
                  </div>
                  {sZone ? (
                    <>
                      <div className="mt-1 font-mono text-base font-semibold">
                        {cur}
                        {fmtPrice(sZone.bottom, dec)} – {cur}
                        {fmtPrice(sZone.top, dec)}
                      </div>
                      <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">
                        {data.priceZone === "supply"
                          ? "Price abhi isi zone ke ANDAR hai — yahan sellers active hote hain, SELL signal ko support milta hai."
                          : `Price is zone se ${(((sZone.bottom - data.livePrice) / data.livePrice) * 100).toFixed(2)}% neeche hai. Price yahan jaye to sellers ke active honay ki umeed hoti hai.`}
                      </p>
                    </>
                  ) : (
                    <p className="mt-1 text-xs text-[var(--dim)]">Price ke upar koi supply zone nahi mila.</p>
                  )}
                </div>
              </div>
              {((dir === "BUY" && data.priceZone === "supply") || (dir === "SELL" && data.priceZone === "demand")) && (
                <p className="mt-3 text-xs leading-relaxed" style={{ color: "var(--wait)" }}>
                  ⚠ Khabardar: signal {dir === "BUY" ? "BUY" : "SELL"} hai lekin price abhi{" "}
                  {data.priceZone === "supply" ? "Seller Zone (Supply)" : "Buyer Zone (Demand)"} ke andar hai — zone
                  signal ke khilaf hai, is trade mein risk zyada hai. Zone se bahar nikalne ka wait karna behtar hai.
                </p>
              )}
              <p className="mt-2 text-xs leading-relaxed text-[var(--dim)]">
                Zone bounce scanner ki ek strategy bhi hai — price Buyer Zone se palte to BUY, Seller Zone se palte to
                SELL signal mein shamil hota hai, aur backtest Win % mein bhi yehi logic chalta hai.
              </p>
            </section>

            {/* Analysis + stats */}
            <div className="mt-4 grid gap-4 md:grid-cols-2">
              <section aria-label="Analysis" className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4">
                <h2 className="font-display text-base font-semibold">Strategy Scanner — konsi strategy mili</h2>
                <ul className="mt-3 space-y-2.5">
                  {data.signal.checks.map((chk) => (
                    <li key={chk.label} className="flex items-center gap-2.5 text-sm">
                      <span
                        className="inline-block h-2.5 w-2.5 shrink-0 rounded-full"
                        style={{
                          background:
                            chk.state === "buy" ? "var(--buy)" : chk.state === "sell" ? "var(--sell)" : "var(--wait)",
                        }}
                      />
                      <span>{chk.label}</span>
                    </li>
                  ))}
                </ul>
                <p className="mt-3 border-t border-[var(--border)] pt-3 text-xs leading-relaxed text-[var(--dim)]">
                  Bot saari strategies scan karta hai — koi <strong className="text-[var(--text)]">ek bhi match</strong> ho
                  to signal ban jata hai, sab ke milne ka wait nahi hota. Direction usi taraf hoti hai jis taraf
                  zyada strategies mili hon; koi strategy na mile to confluence ke jhukao se direction banta hai aur
                  taqat kamzor rehti hai. Signal hamesha pichli
                  <strong className="text-[var(--text)]"> band (closed) candle</strong> par banta hai, is liye wo badalta nahi — repaint nahi hota.
                </p>

                <p className="mt-3 border-t border-[var(--border)] pt-3 text-xs leading-relaxed text-[var(--dim)]">
                  Nayi rejection strategies (XAUUSD 5m backtest se):{" "}
                  <strong className="text-[var(--text)]">Rejection Wick + Reversal</strong> — wick range ka 60% ya
                  body se 2x bari ho, kisi level (S/R, FVG/OB edge, POC) par ho, aur agli band candle opposite
                  direction confirm kare. <strong className="text-[var(--text)]">FVG/OB Rejection</strong> — price
                  zone mein dip karke wapas bahar close ho; buy-side rejections ko extra weight milta hai kyunki
                  backtest mein wo sab se reliable raheen.{" "}
                  <strong className="text-[var(--text)]">Sweep-and-Fail Guard</strong> — level pehle toot chuka ho
                  (us ke paar close hua ho) to wahan reversal signal nahi diya jata, usey breakout samjha jata hai.{" "}
                  <strong className="text-[var(--text)]">MSS Confirmation</strong> — rejection ke saath usi
                  direction ka MSS/BOS ho to taqat mein +1 gina jata hai. Backtest chhota tha (ek session, 8
                  examples), is liye koi fixed Win% claim nahi — upar wala backtest Win% hi asli number hai, aur
                  usi mein ye nayi strategies bhi shaamil hain.
                </p>
              </section>

              <div className="grid grid-cols-2 gap-4">
                <StatBox label="Trend">
                  <div
                    className="font-display text-lg font-bold"
                    style={{ color: data.trend === "UP" ? "var(--buy)" : data.trend === "DOWN" ? "var(--sell)" : "var(--wait)" }}
                  >
                    {data.trend === "UP" ? "UP ▲" : data.trend === "DOWN" ? "DOWN ▼" : "SIDEWAYS"}
                  </div>
                </StatBox>
                <StatBox label="RSI (14)">
                  <RsiGauge rsi={data.rsi} />
                </StatBox>
                <StatBox label="Support (neeche)">
                  <div className="font-mono text-lg font-semibold" style={{ color: "var(--buy)" }}>
                    {data.support != null ? `${cur}${fmtPrice(data.support, dec)}` : "—"}
                  </div>
                  {data.support != null && data.livePrice !== 0 && (
                    <div className="text-xs text-[var(--dim)]">
                      price se {(((data.livePrice - data.support) / data.livePrice) * 100).toFixed(2)}% neeche
                    </div>
                  )}
                </StatBox>
                <StatBox label="POC Level (proxy)">
                  <div className="font-mono text-lg font-semibold">
                    {data.poc != null ? `${cur}${fmtPrice(data.poc, dec)}` : "—"}
                  </div>
                  <div className="text-xs text-[var(--dim)]">
                    pichli candles mein sab se zyada touch hone wala price level — free feed mein real volume nahi
                    milta, is liye ye price-based proxy hai, asal volume profile nahi
                  </div>
                </StatBox>
                <StatBox label="Resistance (upar)">
                  <div className="font-mono text-lg font-semibold" style={{ color: "var(--sell)" }}>
                    {data.resistance != null ? `${cur}${fmtPrice(data.resistance, dec)}` : "—"}
                  </div>
                  {data.resistance != null && data.livePrice !== 0 && (
                    <div className="text-xs text-[var(--dim)]">
                      price se {(((data.resistance - data.livePrice) / data.livePrice) * 100).toFixed(2)}% upar
                    </div>
                  )}
                </StatBox>
              </div>
            </div>

            {/* Backtest */}
            <section aria-label="Backtest" className="mt-4 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="font-display text-base font-semibold">Backtest — peeche ke signals ka result</h2>
                  <p className="mt-0.5 text-xs text-[var(--dim)]">
                    Pichli 300 candles par yehi analysis chala kar dekha gaya: signal ke baad wali candle signal ki taraf band hui ya nahi.
                  </p>
                </div>
                <div className="text-right">
                  <div className="font-mono text-3xl font-bold" style={{ color: winColor }}>
                    {winPct != null ? `${winPct}%` : "—"}
                  </div>
                  <div className="text-[11px] uppercase tracking-wider text-[var(--dim)]">Win rate</div>
                </div>
              </div>
              <div className="mt-3 flex flex-wrap gap-x-6 gap-y-1 font-mono text-sm">
                <span>Signals: <strong>{data.backtest.total}</strong></span>
                <span style={{ color: "var(--buy)" }}>WIN: <strong>{data.backtest.wins}</strong></span>
                <span style={{ color: "var(--sell)" }}>LOSS: <strong>{data.backtest.losses}</strong></span>
              </div>
              {winPct != null && winPct < 55 && (
                <p className="mt-2 text-xs" style={{ color: "var(--wait)" }}>
                  ⚠ Is pair / timeframe par win rate 55% se kam hai — signal kamzor samjho, ya dusra pair / timeframe try karo.
                </p>
              )}
            </section>

            {/* Live signal log */}
            <section aria-label="Signal log" className="mt-4 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-display text-base font-semibold">
                  Live Signal Log — {pairLabel(data.symbol)} {interval}
                </h2>
                {data.logStats.winPct != null && (
                  <span className="font-mono text-sm">
                    Live Win: <strong style={{ color: data.logStats.winPct >= 55 ? "var(--buy)" : "var(--sell)" }}>{data.logStats.winPct}%</strong>
                    <span className="text-[var(--dim)]"> ({data.logStats.wins}W / {data.logStats.losses}L)</span>
                  </span>
                )}
              </div>
              {data.log.length === 0 ? (
                <p className="mt-3 text-sm text-[var(--dim)]">
                  Abhi tak is pair par koi signal record nahi hua. Generate Signal dabane par signal yahan aa jayega; us ka result (WIN/LOSS) agla signal generate karne par update hoga.
                </p>
              ) : (
                <ul className="mt-3 divide-y divide-[var(--border)]">
                  {data.log.map((row) => (
                    <li key={row.id} className="flex flex-wrap items-center gap-x-3 gap-y-0.5 py-2 text-sm">
                      <span
                        className="font-display w-14 font-bold"
                        style={{ color: row.direction === "BUY" ? "var(--buy)" : "var(--sell)" }}
                      >
                        {isForex ? (row.direction === "BUY" ? "BUY ▲" : "SELL ▼") : row.direction === "BUY" ? "CALL ▲" : "PUT ▼"}
                      </span>
                      <span className="font-mono">
                        {cur}
                        {fmtPrice(row.entryPrice, dec)}
                      </span>
                      <span className="text-[var(--dim)]">{fmtTime(row.candleTime)} · {row.confidence} strategies</span>
                      <span
                        className="ml-auto font-mono text-xs font-semibold uppercase"
                        style={{
                          color: row.outcome === "win" ? "var(--buy)" : row.outcome === "loss" ? "var(--sell)" : "var(--wait)",
                        }}
                      >
                        {row.outcome === "pending" ? "⏳ pending" : row.outcome}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            {/* How to trade + honesty */}
            <section aria-label="Guide" className="mt-4 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4">
              <h2 className="font-display text-base font-semibold">Trade kaise leni hai</h2>
              <ol className="mt-2 list-decimal space-y-1.5 pl-5 text-sm leading-relaxed">
                <li>Upar pehle mode select karo — <strong>BINARY</strong> (CALL/PUT, expiry 1 MINUTE ya 5 MINUTES) ya <strong>FOREX</strong> (BUY/SELL, Entry/SL/TP) — phir pair aur timeframe choose karo.</li>
                <li><strong>Generate Signal</strong> dabao — bot usi waqt live analysis karke {isForex ? <><strong>BUY</strong> ya <strong>SELL</strong> signal dega, Entry, Stop Loss, Take Profit aur R:R ke saath.</> : <><strong>CALL (UP)</strong> ya <strong>PUT (DOWN)</strong> signal dega. Trade hamesha agli candle par lagegi.</>}</li>
                <li>Signal ki <strong>taqat</strong> dekho: MAZBOOT ho to theek hai, KAMZOR ho to ya to trade chhoro ya bohot chhota risk lo.</li>
                <li>Step 3 wale panel mein jab <strong>LAGAO</strong> likha aaye, apne broker par usi candle par {isForex ? <>BUY/SELL entry lo aur signal card wala SL/TP lagao (R:R 1:2 base, ATR(14) se).</> : <>CALL ya PUT lagao, expiry {expiryLabel(interval)} rakho — trade usi candle ke close par band hogi.</>}</li>
                <li>Ek trade mein balance ka sirf <strong>1–2%</strong> lagao. Din mein 2 loss ho jayein to ruk jao.</li>
                <li>Pehle demo par test karo, phir real paisa lagana.</li>
              </ol>
              <p className="mt-3 border-t border-[var(--border)] pt-3 text-xs leading-relaxed text-[var(--dim)]">
                Saaf baat: koi bhi bot 100% accuracy nahi de sakta, aur yahan koi banaya hua confidence % nahi dikhaya
                jata — jo Win % dikhta hai wo pichli 300 candles ke asal backtest se aata hai, chahe wo 55% hi kyun na
                ho. Acha signal system 1m/5m par aam tor par 55–65% jeet-ta hai. Ye bot sirf signal deta hai; trade
                tum khud apne broker par lagate ho. Data: forex Yahoo Finance se, crypto Coinbase se — live candles.
                Signal sirf Generate / Scan dabane par banta hai aur khud nahi badalta — agla signal bhi tumhare
                click par hi banega.
              </p>
            </section>
              </div>
            </details>
          </>
        )}

        {/* SB PAIRS SCAN result — ranked list, BEST SIGNAL sab se upar */}
        {scan && !scan.running && (
          <section aria-label="Sab pairs scan result" className="gold-card mt-4 rounded-[var(--radius)] bg-[var(--surface)] p-4 sm:p-5">
            <h2 className="font-display text-lg font-bold" style={{ color: "var(--gold-bright)" }}>
              {isForex ? "Forex" : "Binary"} Scan Result — {scan.rows.length + scan.errors.length}/{scan.total} pairs
              check hue ({isForex ? `${scan.interval} timeframe` : `expiry ${expiryLabel(scan.interval)}`})
            </h2>
            <p className="mt-1.5 text-sm leading-relaxed text-[var(--dim)]">
              Har pair par wahi saari strategies (rejection checks ke saath) band candles par chali hain. Ranking: sab se zyada strategies, phir
              behtareen backtest Win%. Kisi bhi pair par tap karo — us ka signal upar, Generate button ke foran neeche
              (Step 2) khul jayega, trade wali candle aur chart us ke neeche. Scan time:{" "}
              <span className="font-mono">{fmtClock(new Date(scan.finishedAt ?? scan.startedAt).toISOString())}</span>
            </p>
            {bestScan && bestScan.backtest.winPct != null && bestScan.backtest.winPct < 55 && (
              <p className="mt-2 text-sm leading-relaxed" style={{ color: "var(--wait)" }}>
                ⚠ BEST {isForex ? "FOREX" : "BINARY"} SIGNAL ({pairLabel(bestScan.symbol)}) ka backtest Win{" "}
                {bestScan.backtest.winPct}% hai — 55% se
                kam. Chhupaya nahi gaya: is par bhi risk hai, demo par pehle test karo ya agle scan ka wait karo.
              </p>
            )}
            <ol className="mt-3 space-y-2">
              {rankedScan.map((row, i) => {
                const isBest = i === 0;
                const up = row.direction === "BUY";
                const rowWin = row.backtest.winPct;
                return (
                  <li key={row.symbol}>
                    <button
                      onClick={() => openScanPair(row)}
                      aria-label={`${pairLabel(row.symbol)} ka signal kholo`}
                      className="w-full rounded-xl border px-3.5 py-3 text-left"
                      style={{
                        borderColor: isBest ? "var(--gold)" : "var(--border)",
                        borderWidth: isBest ? 2 : 1,
                        background: isBest ? "var(--surface-2)" : "transparent",
                        boxShadow: isBest ? "0 0 0 1px rgba(245,197,24,0.25), 0 10px 30px rgba(0,0,0,0.45)" : undefined,
                      }}
                    >
                      <div className="flex items-center gap-x-3">
                        <span
                          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full font-mono text-sm font-bold"
                          style={{
                            background: isBest ? "var(--accent)" : "var(--surface-2)",
                            color: isBest ? "var(--on-accent)" : "var(--dim)",
                          }}
                        >
                          {i + 1}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-display text-base font-bold">{pairLabel(row.symbol)}</span>
                            <span
                              className="rounded-full px-2 py-0.5 text-[11px] font-bold uppercase tracking-wide text-white"
                              style={{ background: up ? "var(--buy)" : "var(--sell)" }}
                            >
                              {isForex ? (up ? "BUY ↑" : "SELL ↓") : up ? "CALL ↑ UP" : "PUT ↓ DOWN"}
                            </span>
                            {isBest && (
                              <span className="rounded-full bg-[var(--accent)] px-2 py-0.5 text-[11px] font-bold uppercase tracking-wide text-[var(--on-accent)]">
                                ★ BEST {isForex ? "FOREX" : "BINARY"} SIGNAL
                              </span>
                            )}
                            {row.stale && (
                              <span className="rounded-full px-2 py-0.5 text-[11px] font-bold uppercase tracking-wide" style={{ background: "var(--wait)", color: "#141005" }}>
                                Purana data
                              </span>
                            )}
                          </div>
                          <div className="mt-1 text-xs leading-relaxed text-[var(--dim)]">
                            {row.strategyCount} {row.strategyCount === 1 ? "strategy" : "strategies"} ·{" "}
                            {strengthWord(row.strength)} · bare timeframe {row.htfAgree}/{row.htfTotal} agree
                          </div>
                          {isForex && (
                            <div className="mt-1 font-mono text-xs leading-relaxed">
                              Entry {fmtPrice(row.forexPlan.entry, row.priceDecimals)} ·{" "}
                              <span style={{ color: "var(--sell)" }}>
                                SL {fmtPrice(row.forexPlan.stopLoss, row.priceDecimals)}
                              </span>{" "}
                              ·{" "}
                              <span style={{ color: "var(--buy)" }}>
                                TP {fmtPrice(row.forexPlan.takeProfit, row.priceDecimals)}
                              </span>{" "}
                              · R:R 1:{row.forexPlan.rr}
                            </div>
                          )}
                        </div>
                        <div className="shrink-0 text-right">
                          <div className="whitespace-nowrap font-mono text-base font-bold" style={{ color: winPctColor(rowWin) }}>
                            Win {rowWin != null ? `${rowWin}%` : "—"}
                            {rowWin != null && rowWin < 55 ? " ⚠" : ""}
                          </div>
                          <div className="whitespace-nowrap text-[11px] text-[var(--dim)]">
                            Trade candle <span className="font-mono">{fmtTime(row.entryAt)}</span>
                          </div>
                        </div>
                      </div>
                      {isBest && (
                        <p className="mt-2 text-sm leading-relaxed">
                          Ye sab se mazboot {isForex ? "forex" : "binary"} signal hai — tap karo, is pair ka{" "}
                          {isForex ? "Entry / SL / TP plan" : "CALL/PUT signal"} upar Step 2 mein khulega, trade wali
                          candle aur chart us ke neeche.
                        </p>
                      )}
                    </button>
                  </li>
                );
              })}
            </ol>
            {scan.errors.length > 0 && (
              <div className="mt-3 text-sm leading-relaxed" style={{ color: "var(--sell)" }}>
                {scan.errors.map((e) => (
                  <p key={e.symbol}>
                    {pairLabel(e.symbol)}: data nahi mila — dobara scan karo.
                  </p>
                ))}
              </div>
            )}
            <p className="mt-3 text-xs leading-relaxed text-[var(--dim)]">
              Scan ke natije signal log mein save ho gaye hain — pair khol kar "Aur tafseel" mein us ka log dikhega.
              Win% 55% se kam wale pairs par ⚠ laga hai — chhupaya nahi gaya, risk samajh kar faisla karo.
            </p>
          </section>
        )}
      </main>
    </div>
  );
}
