// OTC candles — backend khud laye, member haath se kuch na daale.
//
// Raasta: OTCharts (https://otcharts.com/api), ek third-party market-data
// service jo Quotex / Pocket Option / IQ Option ke OTC books apnay servers
// par record karti hai aur JSON mein deti hai. Hamain broker ka koi
// credential nahi chahiye — na Azan ka Quotex login, na SSID, na session.
// Sirf OTCharts ki apni API key chahiye, aur wo bhi env var se aati hai.
//
// Kyun yehi raasta, demo account kyun nahi (19 Dec 2026 ki research):
//   - Quotex, IQ aur Pocket, teeno ki koi official API nahi hai.
//   - Community wrappers (pyquotex waghera) email/password se HTTP login
//     karke session/SSID nikaalte hain, phir broker ke websocket se baat
//     karte hain. Quotex par demo alag account nahi hai, wohi ek account
//     hai jismein demo/real balance switch hota hai, aur un ke apnay blog
//     ke mutabiq multiple accounts aur automated software dono mana hain.
//     Yani "demo" ke naam par bhi Azan ka asal account hi line par lagta.
//   - Wo session kab khatam hota hai, ye kahin likha nahi. Repos aur guides
//     sirf itna kehte hain ke session waqtan fawaqtan expire hota hai, PIN/
//     2FA dobara maanga ja sakta hai, aur Cloudflare Turnstile script ko rok
//     sakta hai. Netlify function ki filesystem bhi har dafa nayi hoti hai,
//     to session.json wahan bachta hi nahi — us raastay ke liye alag hamesha
//     chalta server chahiye hota, aur feed chup chaap band ho sakti thi.
//   - OTCharts ki key expire nahi hoti jab tak revoke na karo, aur ye seedha
//     HTTPS hai, to Netlify function mein chal jata hai.
//
// Quota ki haqeeqat, kyunke cache isi liye hai:
//   - Free tier: 200 requests PEHLE MAHINAY mein (roz nahi), ek book, paanch
//     instruments, stream nahi, payout nahi. 19 Dec 2026 ko un ki apni site
//     par tazad tha: pricing page free tier dikha raha tha, jabke plans ki
//     tafseel walay safhay par likha tha ke free tier is waqt paused hai aur
//     free keys ko 402 milta hai. Is liye 402 yahan alag error state hai.
//   - API Lite $15/mahina: ek poori book, 7,000 requests roz, payouts, ek
//     stream. Members ke bot ke liye asal mein yehi plan hai; 200 requests
//     mahinay mein sirf test ho sakta hai, bot nahi chal sakta.
//
// Timeframes: Quotex book 60, 300, 600, 900 aur 1800 seconds sab native
// deta hai, to 1m/5m/10m/15m/30m ke liye 1m se jorna nahi parta. Ye ahem hai,
// kyunke live window sirf aakhri 360 bars hai: 360 one-minute candles se
// 30m ki sirf 12 candles banti hain, jo kisi indicator ke liye kaafi nahi.
// Native maangnay par har timeframe ki apni 360 tak mil jati hain, aur ek
// request hi lagti hai. aggregateCandles phir bhi neeche rakha hai, agar kabhi
// koi feed sirf 1m de ya HTF tasdeeq ke liye jorna paray.
//
// Is file mein trade laganay wala koi code nahi hai. Sirf candles parhna hai.

// ---------------------------------------------------------------------------
// Types — Candle ki shakal actions.ts wali hi hai, taake engine ko farq na paray
// ---------------------------------------------------------------------------

export type CandleBar = { t: number; o: number; h: number; l: number; c: number; v: number };

export const OTC_TIMEFRAMES = ["1m", "5m", "10m", "15m", "30m"] as const;
export type OtcTimeframe = (typeof OTC_TIMEFRAMES)[number];

export const OTC_TIMEFRAME_SECONDS: Record<OtcTimeframe, number> = {
  "1m": 60,
  "5m": 300,
  "10m": 600,
  "15m": 900,
  "30m": 1800,
};

/**
 * Cache kitni dair. Chalti hui candle signal ke liye ahem hai, is liye cache
 * lamba nahi rakha ja sakta; lekin har member ke GENERATE par nayi request
 * bhi nahi jaani chahiye. Cache candle ki hadd kabhi paar nahi karta — hadd
 * aatay hi wo khatam ho jata hai, taake band candle purani na milay.
 */
const CACHE_TTL_MS: Record<OtcTimeframe, number> = {
  "1m": 12_000,
  "5m": 30_000,
  "10m": 45_000,
  "15m": 60_000,
  "30m": 90_000,
};

export type OtcPair = {
  /** UI wala naam, maujooda OTC panel se bilkul waisa hi. */
  id: string;
  /** OTCharts ke Quotex book ka symbol, masalan EURUSD_otc. */
  symbol: string;
  decimals: number;
  /** Free tier ke paanch instruments mein hai ya nahi. */
  freeTier: boolean;
  /**
   * Symbol docs mein saaf nazar aaya tha ya andaaza hai. Andaazay walay par
   * 400/404 aaye to module ek dafa catalogue la kar naam se mila leta hai,
   * taake ghalat symbol par pair hamesha ke liye band na ho jaye.
   */
  symbolConfirmed: boolean;
};

// Pehlay 12 maujooda panel walay hain, usi tartib mein. Us ke baad walay
// OTCharts ki docs mein Quotex book par nazar aaye thay (USD/PKR un ki apni
// stream misaal mein tha, aur Azan ke members ke liye wo sab se kaam ka hai).
// Free tier ke paanch, un ki plans wali page ke mutabiq: EUR/USD, GBP/USD,
// USD/JPY, AUD/USD aur Bitcoin.
export const OTC_PAIRS: readonly OtcPair[] = [
  { id: "EUR/USD OTC", symbol: "EURUSD_otc", decimals: 5, freeTier: true, symbolConfirmed: true },
  { id: "GBP/USD OTC", symbol: "GBPUSD_otc", decimals: 5, freeTier: true, symbolConfirmed: true },
  { id: "USD/JPY OTC", symbol: "USDJPY_otc", decimals: 3, freeTier: true, symbolConfirmed: false },
  { id: "AUD/USD OTC", symbol: "AUDUSD_otc", decimals: 5, freeTier: true, symbolConfirmed: false },
  { id: "EUR/JPY OTC", symbol: "EURJPY_otc", decimals: 3, freeTier: false, symbolConfirmed: false },
  { id: "USD/CHF OTC", symbol: "USDCHF_otc", decimals: 5, freeTier: false, symbolConfirmed: false },
  { id: "NZD/USD OTC", symbol: "NZDUSD_otc", decimals: 5, freeTier: false, symbolConfirmed: false },
  { id: "GBP/JPY OTC", symbol: "GBPJPY_otc", decimals: 3, freeTier: false, symbolConfirmed: false },
  { id: "EUR/GBP OTC", symbol: "EURGBP_otc", decimals: 5, freeTier: false, symbolConfirmed: false },
  { id: "USD/CAD OTC", symbol: "USDCAD_otc", decimals: 5, freeTier: false, symbolConfirmed: false },
  { id: "Gold OTC", symbol: "XAUUSD_otc", decimals: 2, freeTier: false, symbolConfirmed: false },
  { id: "BTC/USD OTC", symbol: "BTCUSD_otc", decimals: 1, freeTier: true, symbolConfirmed: false },
  { id: "USD/PKR OTC", symbol: "USDPKR_otc", decimals: 3, freeTier: false, symbolConfirmed: true },
  { id: "USD/INR OTC", symbol: "USDINR_otc", decimals: 4, freeTier: false, symbolConfirmed: true },
  { id: "USD/BDT OTC", symbol: "USDBDT_otc", decimals: 3, freeTier: false, symbolConfirmed: true },
  { id: "USD/NGN OTC", symbol: "USDNGN_otc", decimals: 2, freeTier: false, symbolConfirmed: true },
  { id: "BRL/USD OTC", symbol: "BRLUSD_otc", decimals: 4, freeTier: false, symbolConfirmed: true },
  { id: "AUD/CAD OTC", symbol: "AUDCAD_otc", decimals: 5, freeTier: false, symbolConfirmed: true },
  { id: "AUD/JPY OTC", symbol: "AUDJPY_otc", decimals: 3, freeTier: false, symbolConfirmed: false },
  { id: "EUR/CAD OTC", symbol: "EURCAD_otc", decimals: 5, freeTier: false, symbolConfirmed: false },
];

export function otcPair(id: string): OtcPair | undefined {
  return OTC_PAIRS.find((p) => p.id === id || p.symbol === id);
}

export type OtcErrorCode =
  | "no_key" // OTCHARTS_API_KEY env mein hai hi nahi
  | "key_rejected" // 401: key ghalat, revoke, ya email confirm nahi
  | "free_paused" // 402: free tier paused, ya plan ka masla
  | "not_in_plan" // 403: ye pair/book plan mein nahi khula
  | "quota_exhausted" // 429: requests khatam
  | "pair_not_found" // 400/404: symbol catalogue mein nahi
  | "unknown_pair" // hamari apni list mein nahi
  | "feed_down" // 502, network, timeout
  | "bad_data" // jawab aaya lekin candles ki shakal ghalat
  | "no_candles"; // khaali list: docs ke mutabiq is ka matlab khamosh market hai

export type OtcFeedError = {
  ok: false;
  code: OtcErrorCode;
  /** Member ko dikhanay ke laiq saaf jumla. Is mein key kabhi nahi hoti. */
  message: string;
  status: number | null;
  /** Server ne jo error likha, agar likha ho. Debugging ke liye. */
  serverError: string | null;
  /** Dobara koshish karnay se kuch hoga ya nahi. */
  retryable: boolean;
};

export type OtcCandlesOk = {
  ok: true;
  pair: OtcPair;
  timeframe: OtcTimeframe;
  intervalSec: number;
  /** Sab candles, purani se nayi, chalti hui samet agar feed ne di ho. */
  candles: CandleBar[];
  closed: CandleBar[];
  forming: CandleBar | undefined;
  /**
   * Broker ke hisaab se pair khula hai ya band. Ye bohat ahem hai: hafta ke
   * dinon mein Quotex baray pairs ke OTC version band kar deta hai, lekin
   * qeemat phir bhi chalti rehti hai jo koi trade nahi kar sakta. false ho
   * to signal bilkul na do.
   */
  open: boolean | null;
  /** Payout %, sirf paid plan par. Free par null. */
  payout: number | null;
  gaps: { runs: number; missingBars: number };
  stale: boolean;
  fetchedAt: number;
  fromCache: boolean;
  source: string;
};

export type OtcCandlesResult = OtcCandlesOk | OtcFeedError;

// ---------------------------------------------------------------------------
// Parser — alag rakha hai taake baghair key ke test ho sakay
// ---------------------------------------------------------------------------

type RawCandle = {
  open?: unknown;
  high?: unknown;
  low?: unknown;
  close?: unknown;
  volume?: unknown;
  time?: unknown;
};

function finite(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

/**
 * OTCharts ka jawab hamari Candle shakal mein. `time` unix seconds hai aur
 * Quotex book UTC hai (Pocket Option wala book UTC+2 hota hai, is liye venue
 * badalnay se pehle ye zaroor dekhna). Ghalat rows chhor di jati hain, ek bhi
 * candle ghari nahi jati, aur high/low ko "theek" bhi nahi kiya jata — jo
 * feed ne bheja wohi rehta hai.
 */
export function parseOtchartsCandles(raw: unknown, intervalSec: number): {
  candles: CandleBar[];
  open: boolean | null;
  payout: number | null;
  gaps: { runs: number; missingBars: number };
} | null {
  if (!raw || typeof raw !== "object") return null;
  const body = raw as {
    candles?: unknown;
    open?: unknown;
    payout?: unknown;
    gaps?: { runs?: unknown; missingBars?: unknown };
  };
  if (!Array.isArray(body.candles)) return null;

  const byTime = new Map<number, CandleBar>();
  for (const row of body.candles as RawCandle[]) {
    if (!row || typeof row !== "object") continue;
    const o = finite(row.open);
    const h = finite(row.high);
    const l = finite(row.low);
    const c = finite(row.close);
    const time = finite(row.time);
    if (o === null || h === null || l === null || c === null || time === null) continue;
    if (o <= 0 || h <= 0 || l <= 0 || c <= 0 || h < l) continue;
    // Hadd par floor, taake band/chalti candle ki logic aur client ka
    // countdown ek hi baat kahen (Yahoo walay fetcher ki tarah).
    const t = Math.floor(time / intervalSec) * intervalSec * 1000;
    byTime.set(t, { t, o, h, l, c, v: finite(row.volume) ?? 0 });
  }

  return {
    candles: [...byTime.values()].sort((a, b) => a.t - b.t),
    open: typeof body.open === "boolean" ? body.open : null,
    payout: finite(body.payout),
    gaps: {
      runs: finite(body.gaps?.runs) ?? 0,
      missingBars: finite(body.gaps?.missingBars) ?? 0,
    },
  };
}

/** Band aur chalti candle alag. Candle tab band hai jab us ki hadd guzar jaye. */
export function splitClosedForming(
  candles: CandleBar[],
  intervalSec: number,
  nowMs: number,
): { closed: CandleBar[]; forming: CandleBar | undefined } {
  const closed = candles.filter((c) => c.t + intervalSec * 1000 <= nowMs);
  const last = candles[candles.length - 1];
  const forming = last && last.t + intervalSec * 1000 > nowMs ? last : undefined;
  return { closed, forming };
}

/**
 * Chhoti candles se bari banana. Hadd epoch se milti hai, is liye 5m/10m/15m/
 * 30m sab ghantay se miltay hain jaisay broker ke chart par hotay hain.
 * Jis bucket ki pehli candle hi ghayab ho wo chhor diya jata hai: aadhi
 * candle ko poori dikhana jhoot hai, aur wahi shakal breakout walay rule ko
 * dhoka deti hai. Chalti hui bucket rehti hai, kyunke us ki shuruaat maujood
 * hoti hai.
 *
 * Hisab yaad rakho: 320 bars chahiyein to 5m ke liye 1,600, 15m ke liye 4,800
 * aur 30m ke liye 9,600 one-minute candles lagti hain, jabke Quotex ki live
 * window sirf 360 hai. Isi liye ye fallback hai, asal raasta native tf hai.
 */
export function aggregateCandles(candles: CandleBar[], targetSec: number): CandleBar[] {
  const targetMs = targetSec * 1000;
  const buckets = new Map<number, CandleBar[]>();
  for (const c of candles) {
    const start = Math.floor(c.t / targetMs) * targetMs;
    const list = buckets.get(start);
    if (list) list.push(c);
    else buckets.set(start, [c]);
  }
  const out: CandleBar[] = [];
  for (const [start, list] of [...buckets.entries()].sort((a, b) => a[0] - b[0])) {
    list.sort((a, b) => a.t - b.t);
    const first = list[0];
    const last = list[list.length - 1];
    if (!first || !last || first.t !== start) continue;
    out.push({
      t: start,
      o: first.o,
      h: Math.max(...list.map((c) => c.h)),
      l: Math.min(...list.map((c) => c.l)),
      c: last.c,
      v: list.reduce((s, c) => s + c.v, 0),
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Fetch, cache ke saath
// ---------------------------------------------------------------------------

const BASE = "https://otcharts.com";

function apiKey(explicit?: string): string {
  return (explicit ?? process.env.OTCHARTS_API_KEY ?? "").trim();
}

function venue(): string {
  return (process.env.OTCHARTS_VENUE ?? "quotex").trim() || "quotex";
}

export function otcFeedConfigured(): boolean {
  return apiKey().length > 0;
}

const err = (
  code: OtcErrorCode,
  message: string,
  status: number | null = null,
  serverError: string | null = null,
  retryable = false,
): OtcFeedError => ({ ok: false, code, message, status, serverError, retryable });

function errorForStatus(status: number, serverError: string | null, pair: OtcPair): OtcFeedError {
  switch (status) {
    case 401:
      return err("key_rejected", "OTC feed ki key qabool nahi hui. Netlify mein OTCHARTS_API_KEY check karo, aur ye bhi ke OTCharts par email confirm ho chuka hai.", status, serverError);
    case 402:
      return err("free_paused", "OTCharts ne 402 diya hai. Un ki plans wali page par likha tha ke free tier is waqt paused hai aur free keys ko yehi jawab milta hai, to ya to API Lite ($15/mahina) lena hoga ya un se chat mein poochna hoga.", status, serverError);
    case 403:
      return err("not_in_plan", `${pair.id} is plan mein nahi khula. Free tier par sirf paanch instruments miltay hain (EUR/USD, GBP/USD, USD/JPY, AUD/USD, BTC/USD) aur ek hi book, is liye ya in mein se koi chuno ya API Lite lo.`, status, serverError);
    case 429:
      return err("quota_exhausted", "OTC feed ki requests khatam ho gayi hain. Free tier par mahinay ki 200 hoti hain, API Lite par roz 7,000 aur wo aadhi raat UTC par reset hoti hain.", status, serverError);
    case 400:
    case 404:
      return err("pair_not_found", `${pair.id} (${pair.symbol}) Quotex book ke catalogue mein nahi mila. Ho sakta hai broker ne isay hata diya ho ya symbol ki spelling alag ho.`, status, serverError);
    default:
      return err("feed_down", `OTC feed ne jawab nahi diya (HTTP ${status}). Ye un ki taraf ka masla hai, thori dair baad dobara try karo.`, status, serverError, true);
  }
}

type CacheEntry = { value: OtcCandlesOk; expiresAt: number };
const cache = new Map<string, CacheEntry>();
const inFlight = new Map<string, Promise<OtcCandlesResult>>();

/** Test ke liye. Production mein cache khud khatam hota hai. */
export function clearOtcCache(): void {
  cache.clear();
  inFlight.clear();
  symbolsCache = null;
}

export type FetchOtcOptions = {
  pair: string;
  timeframe: OtcTimeframe;
  /** Default 320, live bot jitni hi. Quotex ki window 360 tak hai. */
  limit?: number;
  forceFresh?: boolean;
  nowMs?: number;
  /** Test injection. Asal code env se key aur global fetch istemal karta hai. */
  apiKey?: string;
  fetchImpl?: typeof fetch;
};

async function requestCandles(
  pair: OtcPair,
  symbol: string,
  timeframe: OtcTimeframe,
  limit: number,
  key: string,
  doFetch: typeof fetch,
): Promise<{ status: number; body: unknown; serverError: string | null } | OtcFeedError> {
  const url = `${BASE}/v1/candles?venue=${encodeURIComponent(venue())}&symbol=${encodeURIComponent(symbol)}&tf=${OTC_TIMEFRAME_SECONDS[timeframe]}&limit=${limit}`;
  let res: Response;
  try {
    res = await doFetch(url, {
      headers: {
        authorization: `Bearer ${key}`,
        accept: "application/json",
        // Un ki docs kehti hain ke CDN kuch default user-agents ko 403 deta
        // hai, is liye apna naam saaf bhejo.
        "user-agent": "AzanTradesBot/2.0 (+https://azan-trades-bot.netlify.app)",
      },
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    return err("feed_down", "OTC feed tak pohnch nahi sakay (network ya timeout). Thori dair baad dobara try karo.", null, null, true);
  }
  const body: unknown = await res.json().catch(() => null);
  const serverError =
    body && typeof body === "object" && typeof (body as { error?: unknown }).error === "string"
      ? ((body as { error: string }).error)
      : null;
  if (!res.ok) return errorForStatus(res.status, serverError, pair);
  return { status: res.status, body, serverError };
}

/**
 * Asal kaam: pair aur timeframe do, asal OTC candles lo ya saaf wajah.
 * Ye kabhi nakli candle nahi banata aur kabhi purani candles ko nayi keh kar
 * nahi deta — feed band ho to error aata hai, andaza nahi.
 */
export async function fetchOtcCandles(options: FetchOtcOptions): Promise<OtcCandlesResult> {
  const pair = otcPair(options.pair);
  if (!pair) {
    return err("unknown_pair", `"${options.pair}" hamari OTC list mein nahi hai.`);
  }
  const key = apiKey(options.apiKey);
  if (!key) {
    return err("no_key", "OTC feed abhi set nahi hui. OTCharts ki key Netlify mein OTCHARTS_API_KEY ke naam se daalni hai, phir ye panel khud chal paray ga.");
  }
  const nowMs = options.nowMs ?? Date.now();
  const intervalSec = OTC_TIMEFRAME_SECONDS[options.timeframe];
  const limit = Math.min(360, Math.max(30, options.limit ?? 320));
  const cacheKey = `${venue()}|${pair.symbol}|${options.timeframe}|${limit}`;

  if (!options.forceFresh) {
    const hit = cache.get(cacheKey);
    if (hit && hit.expiresAt > nowMs) {
      // Band/chalti dobara hisab karo, kyunke waqt aagay barh chuka hai.
      const { closed, forming } = splitClosedForming(hit.value.candles, intervalSec, nowMs);
      return { ...hit.value, closed, forming, fromCache: true };
    }
    const pending = inFlight.get(cacheKey);
    if (pending) return pending;
  }

  const run = (async (): Promise<OtcCandlesResult> => {
    const doFetch = options.fetchImpl ?? fetch;
    let symbol = pair.symbol;
    let answer = await requestCandles(pair, symbol, options.timeframe, limit, key, doFetch);

    // Symbol andaaza tha aur nahi mila? Catalogue se naam mila kar ek dafa
    // aur koshish karo. Catalogue 6 ghantay cache rehta hai, to ye quota par
    // bojh nahi banta.
    if ("ok" in answer && answer.code === "pair_not_found" && !pair.symbolConfirmed) {
      const catalogue = await fetchOtcSymbols({ apiKey: key, fetchImpl: doFetch, nowMs });
      if (catalogue.ok) {
        const wanted = pair.id.replace(/[^A-Z]/gi, "").toUpperCase();
        const match = catalogue.symbols.find(
          (s) => s.name.replace(/[^A-Z]/gi, "").toUpperCase() === wanted,
        );
        if (match && match.symbol !== symbol) {
          symbol = match.symbol;
          answer = await requestCandles(pair, symbol, options.timeframe, limit, key, doFetch);
        }
      }
    }
    if ("ok" in answer) return answer;

    const parsed = parseOtchartsCandles(answer.body, intervalSec);
    if (!parsed) {
      return err("bad_data", "OTC feed se ghalat shakal ka data aaya. Dobara try karo, aur agar yehi aata rahay to un ki API badal gayi hai.", answer.status, answer.serverError, true);
    }
    if (parsed.candles.length === 0) {
      return err("no_candles", `${pair.id} par is waqt koi candle nahi mil rahi. Broker ne pair band kiya ho sakta hai, doosra pair try karo.`, answer.status, answer.serverError, true);
    }

    const fetchedAt = options.nowMs ?? Date.now();
    const { closed, forming } = splitClosedForming(parsed.candles, intervalSec, fetchedAt);
    const last = parsed.candles[parsed.candles.length - 1];
    const value: OtcCandlesOk = {
      ok: true,
      pair: { ...pair, symbol },
      timeframe: options.timeframe,
      intervalSec,
      candles: parsed.candles,
      closed,
      forming,
      open: parsed.open,
      payout: parsed.payout,
      gaps: parsed.gaps,
      stale: last ? fetchedAt - last.t > intervalSec * 1000 * 3 : true,
      fetchedAt,
      fromCache: false,
      source: `OTCharts · Quotex OTC (${symbol})`,
    };
    const nextBoundary = (Math.floor(fetchedAt / (intervalSec * 1000)) + 1) * intervalSec * 1000;
    cache.set(cacheKey, {
      value,
      expiresAt: Math.min(fetchedAt + CACHE_TTL_MS[options.timeframe], nextBoundary),
    });
    return value;
  })();

  if (!options.forceFresh) {
    inFlight.set(cacheKey, run);
    void run.finally(() => inFlight.delete(cacheKey)).catch(() => undefined);
  }
  return run;
}

// ---------------------------------------------------------------------------
// Catalogue aur usage
// ---------------------------------------------------------------------------

export type OtcSymbol = {
  symbol: string;
  name: string;
  payout: number | null;
  isOtc: boolean | null;
  open: boolean | null;
};

let symbolsCache: { symbols: OtcSymbol[]; expiresAt: number } | null = null;

/**
 * Book ka poora catalogue, payout aur khula/band samet. Ek request lagti hai,
 * is liye 6 ghantay cache. Free tier par ye sirf wohi paanch deta hai jo key
 * parh sakti hai, jo asal mein kaam ki baat hai: UI wohi pairs dikhaye jo
 * waqai miltay hain.
 */
export async function fetchOtcSymbols(options: {
  apiKey?: string;
  fetchImpl?: typeof fetch;
  nowMs?: number;
  forceFresh?: boolean;
} = {}): Promise<{ ok: true; symbols: OtcSymbol[]; fromCache: boolean } | OtcFeedError> {
  const key = apiKey(options.apiKey);
  if (!key) return err("no_key", "OTC feed abhi set nahi hui. OTCharts ki key Netlify mein OTCHARTS_API_KEY ke naam se daalni hai.");
  const nowMs = options.nowMs ?? Date.now();
  if (!options.forceFresh && symbolsCache && symbolsCache.expiresAt > nowMs) {
    return { ok: true, symbols: symbolsCache.symbols, fromCache: true };
  }
  let res: Response;
  try {
    res = await (options.fetchImpl ?? fetch)(`${BASE}/v1/symbols?venue=${encodeURIComponent(venue())}`, {
      headers: { authorization: `Bearer ${key}`, accept: "application/json", "user-agent": "AzanTradesBot/2.0" },
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    return err("feed_down", "OTC feed tak pohnch nahi sakay. Thori dair baad dobara try karo.", null, null, true);
  }
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const serverError =
      body && typeof body === "object" && typeof (body as { error?: unknown }).error === "string"
        ? (body as { error: string }).error
        : null;
    return errorForStatus(res.status, serverError, OTC_PAIRS[0] as OtcPair);
  }
  const list = (body as { symbols?: unknown })?.symbols;
  if (!Array.isArray(list)) return err("bad_data", "OTC catalogue ki shakal ghalat aayi.", res.status, null, true);
  const symbols: OtcSymbol[] = [];
  for (const row of list as Record<string, unknown>[]) {
    if (typeof row?.symbol !== "string") continue;
    symbols.push({
      symbol: row.symbol,
      name: typeof row.name === "string" ? row.name : row.symbol,
      payout: finite(row.payout),
      isOtc: typeof row.isOtc === "boolean" ? row.isOtc : null,
      open: typeof row.open === "boolean" ? row.open : null,
    });
  }
  symbolsCache = { symbols, expiresAt: nowMs + 6 * 60 * 60 * 1000 };
  return { ok: true, symbols, fromCache: false };
}

/** Quota kitni bachi. Ye endpoint khud quota nahi khata, to jab chaho pooch lo. */
export async function fetchOtcUsage(options: { apiKey?: string; fetchImpl?: typeof fetch } = {}): Promise<
  | { ok: true; plan: string | null; used: number | null; quota: number | null; remaining: number | null; per: string | null; resets: number | null }
  | OtcFeedError
> {
  const key = apiKey(options.apiKey);
  if (!key) return err("no_key", "OTC feed abhi set nahi hui. OTCharts ki key Netlify mein OTCHARTS_API_KEY ke naam se daalni hai.");
  let res: Response;
  try {
    res = await (options.fetchImpl ?? fetch)(`${BASE}/v1/usage`, {
      headers: { authorization: `Bearer ${key}`, accept: "application/json", "user-agent": "AzanTradesBot/2.0" },
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    return err("feed_down", "OTC feed tak pohnch nahi sakay.", null, null, true);
  }
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const serverError =
      body && typeof body === "object" && typeof (body as { error?: unknown }).error === "string"
        ? (body as { error: string }).error
        : null;
    return errorForStatus(res.status, serverError, OTC_PAIRS[0] as OtcPair);
  }
  const b = body as {
    plan?: unknown;
    planName?: unknown;
    requests?: { used?: unknown; quota?: unknown; remaining?: unknown; per?: unknown; resets?: unknown };
  };
  return {
    ok: true,
    plan: typeof b.planName === "string" ? b.planName : typeof b.plan === "string" ? b.plan : null,
    used: finite(b.requests?.used),
    quota: finite(b.requests?.quota),
    remaining: finite(b.requests?.remaining),
    per: typeof b.requests?.per === "string" ? b.requests.per : null,
    resets: finite(b.requests?.resets),
  };
}
