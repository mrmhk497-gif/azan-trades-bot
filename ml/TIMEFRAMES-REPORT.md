# Timeframes report — binary 1m–30m, forex 1m–4H (19 Dec 2026)

Har number asal data se aaya hai, aur binary ke saaray numbers out-of-sample
hain: model ne test wali candles pehle kabhi nahi dekhi theen. 70% kahin nahi
hai, aur jahan timeframe kamzor nikla hai wahan saaf likha hai ke kamzor hai.
Timeframe list se kuch nahi nikala gaya — Azan ki list poori hai, bas har
timeframe apna asal number saath le kar aayega.

Sab se ahem baat pehle: **binary mein bara timeframe zyada acha nahi hai.**
10m, 15m aur 30m takreeban 5m ke aas paas hi hain (53–55%), signals kam ho
jatay hain, aur haftay se haftay ka farq barh jata hai. Aur **forex plan kisi
bhi timeframe par spread ke baad munafa nahi deta** — chhotay timeframes par
spread trade ko kha jata hai, baron par direction ka edge hi nahi hai. Ye
dono baatein neeche numbers ke saath hain.

---

## 1. Binary: paanch timeframes

Ye wohi configuration hai jo main live laganay ki tajweez de raha hoon (neeche
wajah hai): pehle gate setup dhoondhta hai — exhaustion ya Bollinger+RSI
mean-reversion — phir model sirf un candidates ko rank karta hai, aur signal
tab banta hai jab model gate ki direction se raazi ho.

| Timeframe | Win% (out-of-sample) | Signals (non-tie n) | Roz signals (20 pairs) | Test ka arsa | Crypto | Forex+gold |
|---|---|---|---|---|---|---|
| 1m | 54.7% | 2,110 | ~724 | 3 din (16–18 Dec) | 58.1% (702) | 53.0% (1,408) |
| 5m | 54.6% | 2,511 | ~91 | 28 din (21 Nov–19 Dec) | 58.2% (993) | 52.2% (1,518) |
| **10m** | **54.5%** ±0.7 | 4,737 | ~115 | 42 din, 6 haftay (7 Nov–19 Dec) | 59.1% (1,119) | 53.1% (3,618) |
| **15m** | **53.8%** ±0.9 | 3,334 | ~80 | 42 din, 6 haftay | 56.1% (841) | 53.0% (2,493) |
| **30m** | **53.4%** ±1.2 | 1,758 | ~42 | 42 din, 6 haftay | 56.2% (370) | 52.7% (1,388) |

1m/5m ke numbers pichlay kaam ke hain (`REPORT.md`, `server/src/ml.ts`) taake
table ek saath parhi ja sakay; 1m ka sample sirf teen din ka hai, is liye us
par sab se kam bharosa karo. 10m par roz signals 5m se zyada is liye hain ke
tajweez-shuda threshold naram hai (model ki razamandi, 0.55 ka cut nahi), ye
nahi ke 10m par zyada setups bantay hain.

Breakeven yaad rakho: 90% payout par 52.6%, 85% par 54.1%, 80% par 55.6%. Yani
crypto achay payout par breakeven se upar hai, forex 80–85% par neeche ya
barabar — aur ye broker ki feed ke farq se pehle hai.

### Kaun sa mazboot, kaun sa kamzor

**10m naye teenon mein sab se behtar hai**, lekin us ka pehla hafta 48.5% tha
aur aakhri 61.3%. Ye farq asal hai, model ki ghalti nahi: kuch haftay setup
kaam karta hai, kuch haftay nahi. Member ko wohi bura hafta bhi jeena paray
ga, is liye UI mein 54.5% ko waada mat banao.

**15m kamzor hai, aur khaas tor par us ka candidate model sikka hai.** Candidate
ranking ka AUC 0.4999 aaya — yani model candidates ko tarteeb denay mein kuch
bhi nahi jaanta — aur quintiles bhi nahi charhtay (53.6 / 55.2 / 52.3 / 53.1 /
53.6). Gate akela 53.6% tha, candidate filter ke baad bhi takreeban wohi.
15m par "mazboot" tier bhi mazboot nahi nikla (0.55 par 53.3%, aam signal
53.8% se neeche), is liye 15m par strength ka lafz ehtiyaat se use karo ya bilkul
na karo.

**30m ka sample chhota hai.** 42 din mein 1,758 non-tie signals, ±1.2 point
standard error, aur haftay 46.6% se 58.9% tak gaye. 53.4% ko 53.4 hi mat
samjho — asal number aasani se 51% ya 56% ho sakta hai. Crypto 30m par sirf
370 signals hain.

Ek aur cheez jo chhupani nahi chahiye: maine har timeframe par kai combinations
dekhi hain, to jo cell sab se acha lagta hai (maslan 10m mean-reversion +
model ki mazboot razamandi, 57.1%, n=1,258; ya 30m par 56.5%, n=650) wo
selection se kuch phoola hua hai. Isi liye tajweez har timeframe ke liye alag
tuned threshold nahi hai, balkay ek hi configuration hai jo 1m par pehle se
chal rahi hai. Direction ka asar har jagah ek jaisa hai — model raazi ho to
setup behtar hota hai — us par bharosa hai, exact percentage par nahi.

### Threshold ki tables

Candidate model (5m wala tareeqa, gate ke candidates par p(win)):

| Threshold | 10m Win% (n, roz) | 15m Win% (n, roz) | 30m Win% (n, roz) |
|---|---|---|---|
| Gate akela | 53.7% (6,390, 155) | 53.6% (4,606, 111) | 52.6% (2,487, 60) |
| 0.50 | 54.4% (4,156, 101) | 53.4% (2,955, 71) | 52.5% (1,615, 39) |
| 0.52 | 55.1% (3,507, 85) | 53.5% (2,529, 61) | 52.6% (1,455, 35) |
| 0.55 | 54.5% (2,552, 62) | 53.5% (1,893, 46) | 53.1% (1,168, 28) |
| 0.58 | 54.5% (1,681, 41) | 54.1% (1,297, 31) | 54.5% (886, 21) |
| 0.60 | 54.7% (1,210, 29) | 53.5% (962, 23) | 54.0% (718, 17) |

Gate + direction model ki razamandi (jo main tajweez de raha hoon):

| Score gate ki taraf | 10m | 15m | 30m |
|---|---|---|---|
| >0.50 (signal) | **54.5%** (4,737, 115/roz) | **53.8%** (3,334, 80/roz) | **53.4%** (1,758, 42/roz) |
| ≥0.52 | 54.8% (3,594, 87) | 52.6% (2,592, 63) | 53.8% (1,477, 35) |
| ≥0.55 (mazboot) | 55.4% (1,903, 46) | 53.3% (1,397, 34) | 55.2% (998, 24) |
| ≥0.58 | 58.3% (839, 20) | 53.1% (531, 13) | 56.2% (577, 14) |

**Tajweez:** teeno par signal = gate + model ki razamandi (>0.50), mazboot =
≥0.55, aur 15m par mazboot ka lafz na dikhao kyunke wahan wo sach nahi hai.
Wajah volume hai. 30m par 0.55 ka cut lagao to poori 20 pairs par roz 24
signals rehtay hain, yani ek pair par din mein ek se bhi kam — member ko bot
khaali lagay ga aur wo samjhay ga ke bot toota hua hai. Razamandi par 30m roz
42 deta hai (weekday par zyada, kyunke forex weekend par band hota hai), aur
Win% ka farq itna nahi ke us ke badlay aadha bot khaali kar diya jaye. 10m par
candidate model 0.52 par 55.1% (85/roz) deta hai aur wo bhi qabil-e-qubool
hai, lekin phir har timeframe ka apna raasta hoga aur numbers ko UI mein sahi
rakhna mushkil ho jayega.

Direction model akela, bina gate ke, har jagah kamzor hai: 0.55 par 10m 52.4%
(n=11,763), 15m 51.5% (10,589), 30m 51.4% (9,609). Gate hi asal kaam kar raha
hai, model sirf chhaant raha hai. AUC bhi yehi kehta hai — 10m 0.511, 15m
0.513, 30m 0.510, aur crypto har jagah forex se behtar.

### Data kahan se aaya, aur tareeqa

- **Forex/gold/DXY:** Yahoo. 15m aur 30m seedha (`interval=15m/30m`,
  `range=60d`). Yahoo ke paas 10m hai hi nahi, to 10m taaza Yahoo 5m se banaya.
  `range=60d` asal mein takreeban 81 calendar din deta hai (28 Sep–18 Dec), aur
  yehi chhat hai: 6mo/1y maango to Yahoo HTTP 422 deta hai, aur `max` chup
  chaap monthly bars de deta hai.
- **Crypto:** Coinbase. 15m seedha (granularity 900); Coinbase ke paas 600s ya
  1800s nahi, to 10m 5m se aur 30m 15m se. Coinbase saalon ka data de deta,
  lekin maine usay forex wali khirki par rakha — warna pooled model crypto ke
  aisay regime par train hota jo forex ne dekha hi nahi.
- **Candles:** 10m 180,978 (21 pairs), 15m 120,853, 30m 60,488. Gold/silver/DXY
  9 Oct se shuru hotay hain, baqi 28 Sep se.
- **Candle ki hadd:** buckets epoch-aligned hain, to 10m candle hamesha
  :00/:10/…/:50 par khulti hai chahe source series kahin se bhi shuru ho. Bucket
  tabhi banta hai jab us ki saari sub-candles apni theek jagah par maujood hon —
  aadhi candle ka jhoota open gap se badtar hai. 10m par 224 incomplete buckets
  giray, 30m par 3. Chalti hui (forming) candle har jagah gira di, warna aakhri
  training target aadhi candle ki price hota.
- **Walk-forward:** 6 haftawaar test folds (7 Nov–19 Dec), 5m ke 4 ki jagah,
  kyunke 30m ki ek candle chhe 5m candles hai aur 4 haftay ka sample kuch
  kehnay ke qabil na rehta. Aakhri 4 haftay alag se bhi hain
  (`results/timeframes_*.json`), taake 5m ke saath parha ja sakay: candidate
  0.55 par 10m 56.3%, 15m 54.5%, 30m 53.1% — lekin ye wohi arsa hai jis mein
  aakhri hafta ghair-mamooli acha tha, is liye 6 hafton wala number hi asal hai.
- **Lookahead:** random split kahin nahi. Har boundary par purge hai — training
  row ki target candle khatam ho chuki honi chahiye is se pehle ke calibration
  ya test shuru ho, jo puranay scripts se ek candle zyada sakht hai, aur script
  is par assert karta hai. Features ki causality bhi check ki: aagay ki saari
  candles mita do to row ke features bilkul nahi badaltay (max farq 0.0).
- **Target:** wohi realistic binary — agli candle ka close banaam agli candle
  ka open, sirf contiguous candles, ties alag ginay gaye.

### EUR/USD ab bhi band rehna chahiye — saboot

Baray timeframe par masla kam hota hai, khatam nahi hota. Yahoo EUR/USD ko
takreeban 1.21 pip ke grid par deta hai (GBP/USD ka grid 0.18 pip hai), aur ye
grid timeframe ke saath nahi badalta:

| Pair | 10m tie% / grid | 15m tie% / grid | 30m tie% / grid | 30m unique closes |
|---|---|---|---|---|
| EUR/USD | 22.1% / 1.21 pip | 18.5% / 1.21 | 11.7% / 1.21 | 504 (2,794 candles) |
| GBP/USD | 3.2% / 0.18 | 2.8% / 0.18 | 2.0% / 0.18 | 1,824 |
| AUD/USD | 11.5% / 0.46 | 9.0% / 0.46 | 6.1% / 0.48 | 963 |
| NZD/USD | 9.1% / 0.30 | 7.3% / 0.31 | 4.9% / 0.31 | 993 |

30m par bhi EUR/USD ki har nawein candle tie hai, aur median move 2.5 pips hai
yani sirf do grid steps. Model wahan phir rounding bounce seekh lay ga jo
broker ki feed par hai hi nahi. Maine khud se on nahi kiya. AUD/USD aur NZD/USD
bhi dekhne ke qabil hain — 10m par 11.5% aur 9.1% ties — lekin 5m par wo pehle
se chal rahay hain aur un ke per-pair numbers (10m 0.55 par AUD 53.5%, NZD
48.4%) EUR/USD jaisay jhootay achay nahi hain, is liye main ne unhein nahi
chhera. Faisla Azan ka hai.

Rollover wala usool bhi wohi hai, ek sakhti ke saath: forex/gold tab bhi bahar
hai jab *trade honay wali* candle 21:00 UTC ya us ke baad khulay. 5m par ye
paanch minute ka farq tha; 30m par 20:30 ka signal warna seedha 21:00 ki
rollover candle trade karta. Server mein ye check isi tarah lagana hoga
(`ml.ts` abhi sirf signal candle ka ghanta dekhta hai).

Feed ka farq baray timeframe par kam takleef deta hai, ye ek asal faida hai:
forex candles jin ka move 1 pip ya kam ho — 10m 28.7%, 15m 23.5%, 30m 17.1%
(5m par 34%, 1m par 53%). Yani 30m ka number live par 1m ke number se zyada
qareeb utray ga, chahe kagaz par chhota lagay.

---

## 2. Forex plan: saat timeframes

| Timeframe | Trades | TP1 pehle | R/trade (spread se pehle) | Forex R/trade spread ke baad | Median SL | Data |
|---|---|---|---|---|---|---|
| 1m | 5,304 | 50.6% | +0.051 ±0.016 | **−0.72** | 2.0 pips (gold $1.41) | 10 din |
| 5m | 14,262 | 50.4% | +0.038 ±0.010 | **−0.47** | 3.1 pips (gold $3.83) | 82 din |
| 10m | 7,367 | 50.4% | +0.037 ±0.013 | **−0.32** | 4.4 pips (gold $5.70) | 82 din |
| 15m | 4,961 | 49.7% | +0.008 ±0.016 | **−0.26** | 5.4 pips (gold $7.21) | 82 din |
| 30m | 2,458 | 48.6% | −0.017 ±0.023 | **−0.20** | 7.7 pips (gold $10.42) | 82 din |
| 1H | 12,425 | 48.0% | −0.025 ±0.010 | **−0.14** | 12.2 pips (gold $12.48) | 2 saal |
| 4H | 2,846 | 48.8% | −0.016 ±0.021 | **−0.04** | 22.9 pips (gold $28.16) | 2 saal |

Is table ko seedha parho: chhotay timeframes par direction mein halka sa edge
hai jo spread se chhota hai, aur baray timeframes par edge hi nahi hai lekin
spread bhi chhota parta hai. 4H sab se kam nuqsan wala hai, munafe wala nahi.
1H aur 4H ke numbers sab se zyada bharosay ke qabil hain kyunke wo do saal par
hain, ek regime par nahi — aur wo dono minus hain, dono aadhe hisso mein bhi
minus (1H: −0.012 / −0.038). Crypto forex plan har jagah aur bura hai (4H par
TP1 pehle sirf 42.5%, −0.14R), jo binary se ulta hai, kyunke wahan candle ki
direction aur yahan SL tak ka safar alag sawal hain.

### Spread wala hisaab, numbers mein

1m par SL ausatan 2.0 pips ka hai. Ek pip ka spread us ka aadha hai, aur
crosses par spread ek pip se zyada hota hai — backtest mein 1m forex par spread
ki ausat laagat **0.80R fi trade** aayi (median 0.72R), jabke edge +0.08R tha.
5m par laagat 0.51R, 10m 0.36R, 15m 0.29R, 30m 0.20R, 1H 0.13R, 4H 0.06R. Yani
1m aur 5m par masla direction ka nahi hai aur behtar model se hal nahi hoga;
SL itna tang hai ke spread hi trade hai. Gold par bhi yehi: 1m SL $1.41, gold
ka spread aam tor par 20–35 cents aur news par kahin zyada.

Spread ke numbers **andazay hain, Azan ke broker ke quotes nahi**: majors 1.0
pip, EUR/JPY/EUR/GBP/NZD/EUR/CHF 1.6, baqi crosses 2.2, gold 25 cents, silver
20. DXY ko spread wali ausat se bahar rakha hai kyunke wo index hai, pip par
trade honay wala pair nahi. Agar Azan ka broker is se aadha spread deta hai to
bhi 1m/5m minus rehtay hain; 4H takreeban breakeven ho jata hai. Script har
trade ka SL pips mein rakhta hai, to asal broker spread daal kar dobara chalana
do minute ka kaam hai.

### Tareeqa, aur 4H ka data

Rules wohi jo live `forexPlanFromCandles` mein hain: exhaustion setup, SL 5-candle
swing ke paar + 0.25 ATR buffer (0.7–2 ATR mein band), TP1 = 1R, TP2 = 2R, entry
agli candle ke open par, har pair par non-overlapping trades, 48 bars ki hadd,
aur jo bar SL aur TP dono chhuay wo SL gina gaya. Do cheezein puranay script se
behtar ki hain: spread charge kiya, aur timeout wali trade ko 0R maanay ki
jagah asal closing price par mark kiya. 1m par EUR/GBP/AUD/NZD bahar hain,
kyunke un ki 1m feed asli 1m nahi hai aur live bhi un par yehi kahay ga.
Weekend gap trades ke andar 1m par 0.4% aur 4H par 10.9% hain — 4H ki trade
aksar weekend ke paar jati hai, aur gap par SL wahan nahi milta jahan backtest
maan raha hai, to 4H ka asal number is se kuch bura hoga.

**4H:** Yahoo seedha `4h` deta hai, lekin main ne wo use nahi kiya, aur wajah
ahem hai. Us ki boundaries US daylight saving ke saath badalti hain — sardiyon
mein 00/04/08 UTC, garmiyon mein 23/03/07, aur gold 05/09/13 par chalta hai —
to "candle is waqt band hogi" wala waada saal ka aadha hissa ghalat hota aur
har pair par alag. Is ki jagah 4H 1H se epoch-aligned buckets mein banaya hai
(00/04/08/12/16/20 UTC, har pair ek jaisa), aur live server bhi yehi karta hai,
to backtest wohi cheez naap raha hai jo chalegi. Yahoo 1H do saal tak deta hai
(`interval=60m&range=2y`, takreeban 12,500 bars fi pair), Coinbase bhi utna hi
liya. Incomplete 4H buckets 4,156 giray, zyada tar gold/silver ke rozana halt
aur Friday close ki wajah se.

---

## 3. Server ka kaam jo ho gaya hai

Forex ki maths kabhi timeframe jaanti hi nahi thi — ATR, RSI aur 5-candle swing
khud scale ho jatay hain. Jo cheez usay do buttons par rokay hue thi wo type,
fetcher aur backtest note thay, aur teeno ab aam hain
(`server/src/actions.ts`, test copy mein; UI ko haath nahi lagaya, deploy nahi
kiya):

- `TIMEFRAMES` / `TIMEFRAME_SEC` ek jagah hain. `forexInterval` ab saaton
  timeframes leta hai, `ForexResult.interval` bhi, aur zod schema bhi.
- `fetchCandlesFor` har timeframe banana jaanta hai. Ranges is hisaab se rakhi
  hain ke har timeframe takreeban 320 candles de — 30m par purani 5-day range
  sirf ~170 deti, aur model ko 200 chahiyein. Coinbase ab peeche ki taraf page
  karta hai, kyunke ek request 300 candles par rukti hai aur 320 4H candles ke
  liye 1,280 hourly chahiyein.
- Har timeframe ka apna `FOREX_BACKTEST_NOTES` note hai, spread ke baad walay
  number ke saath, taake member ko wohi sach dikhay jo us ne chuna hai. Chhotay
  SL par plan ke andar bhi warning aati hai.
- 1m par EUR/GBP/AUD/NZD `data_unreliable` ke saath wajah detay hain. Timeframe
  list mein rehta hai; pair kehta hai ke wo jawab kyun nahi de sakta.

Test kiya hai, sirf likha nahi: `scripts/test-timeframes.mjs` ne BTC, GBP/JPY,
gold aur EUR/USD par saaton timeframes live fetch kiye — sab par 320 candles,
sab boundaries aligned, kuch nahi phata (4H crypto ~1.1s, baqi us se kam).
Saturday tha to forex ne `market_closed` kaha, jo sahi hai; script plan ko
"market khula hota to" walay waqt par bhi chalata hai taake maths bhi test ho.
`getSignal` ko `forexInterval` 1m/10m/30m/4h ke saath bhi chalaya, aur
`tsc --noEmit` saaf hai.

## 4. Binary integration ke liye kya tayyar hai, kya baqi hai

Tayyar hai, test copy mein:

- `ml/model_10m.json`, `model_15m.json`, `model_30m.json` — wohi shakal jo
  `model_1m.json` ki hai, 350 trees, 118 features, Platt params aakhri fold se.
  Candidate models bhi hain (`model_*_candidate.json`, 250 trees), lekin upar
  wali wajah se main direction models laganay ki tajweez de raha hoon.
- `features.js` aur `inference.js` ko timeframe ke liye koi tabdeeli nahi
  chahiye thi — `intervalSec` pehle se parameter tha. Ek cheez jori hai:
  `aggregateCandles`, jo live aur training dono ke liye ek hi function hai. Wo
  partial newest bucket ko forming candle ke tor par rakhta hai (pre-alert ko
  wo chahiye), aur closed bucket sirf complete honay par deta hai.
- Verification (`scripts/timeframes_verify_js.py`): features.js banaam
  features.py asal candles par 10m/15m/30m aur regression ke tor par 5m par bhi
  — max farq ~7e-11, NaN mismatches 0, gate mismatches 0. Aggregation JS banaam
  Python training CSVs: farq bilkul 0.0, boundaries aligned. Inference LightGBM
  ke khilaf aam tor par ~1e-6 ke andar hai; 30m par kuch rows par farq ~0.01 tak
  gaya, kyunke waqt walay features (`hour_sin` waghera) ki 30m par thori si
  distinct values hain aur kuch splits theek un par baithay hain. Ye puranay
  models mein bhi tha (5m par ek row 0.001), 30m par zyada nazar aata hai. Score
  kabhi kabhar 0.01 idhar udhar hoga; direction par asar sirf tab paray ga jab
  score theek 0.50 ke paas ho.

Baqi hai, aur ye main agent ka kaam hai kyunke UI aur binary raasta usi ke paas
hai:

1. `server/src/ml.ts`: teen models import karo, `assessMl` ko 10m/15m/30m par
   1m walay raastay par bhejo lekin gate poora `candidateDirection` rakho
   (1m sirf exhaustion use karta hai, naye teenon ne poora gate test kiya hai),
   `ML_THRESHOLDS` mein signal 0.5 / mazboot 0.55, `EXCLUDED` mein teeno par
   sirf EUR/USD, aur rollover check trade honay wali candle par bhi.
2. `actions.ts` mein binary `interval` abhi `z.enum(["1m","5m"])` hai (getSignal
   aur scanPair dono), `fetchPairAnalysis`/`binaryStateFor`/`recordSignal` ki
   types bhi, aur `intervalSec = interval === "1m" ? 60 : 300` teen jagah hai —
   wo `TIMEFRAME_SEC` se aana chahiye. HTF spec ko bhi timeframe ke hisaab se
   barhna hoga (30m ke liye 15m HTF ka koi matlab nahi; maslan 10m→30m/1H,
   15m→1H/4H, 30m→1H/4H). Fetcher tayyar hai, to ye sirf spec ki table hai.
3. `RESEARCH_BACKTEST` mein teen entries. Numbers tayyar hain, tajweez-shuda
   configuration ke: 10m overall total 4,822, wins 2,581, losses 2,156, ties
   85, 54.49% (crypto 59.07%, n=1,126; forex 53.07%, n=3,696). 15m total 3,377,
   wins 1,794, losses 1,540, ties 43, 53.81% (crypto 56.12%, forex 53.03%). 30m
   total 1,772, wins 939, losses 819, ties 14, 53.41% (crypto 56.22%, forex
   52.67%). Scope wali line mein 42 din, 20 pairs, EUR/USD aur rollover ki
   exclusion, aur news blackout ka test mein na hona likhna hoga.
4. Pre-alert ka waqt: 30m par TAYYAR RAHO aadha ghanta pehle aayega. Forming
   candle itni dair mein kahin bhi band ho sakti hai, to UI mein confirm ka
   waqt aur "abhi candle chal rahi hai" saaf hona chahiye, warna member aadha
   ghanta pehle trade le lay ga.
5. Scan ki raftaar: 30m/4H crypto par Coinbase ki kai requests lagti hain
   (~0.7–1.1s fi pair). Poora scan parallel hai to theek rehna chahiye, lekin
   deploy se pehle ek dafa naap lena.

OTC ko maine nahi chhera, wo doosray agent ke paas hai. Bas itna kehna hai ke
ye models live market par train hain; OTC par inhein chalana ho to wo ek alag
daawa hoga jis ka test nahi hua, aur UI mein in numbers ko OTC ke numbers ke
tor par mat dikhana.

## 5. Files

- Models: `ml/model_10m.json`, `model_15m.json`, `model_30m.json` (+ candidate
  aur `.txt` versions)
- Scripts: `ml/scripts/timeframes_fetch.py`, `timeframes_fetch_1h.py`,
  `timeframes_train.py`, `timeframes_combos.py`, `timeframes_verify_js.py`,
  `backtest/forex-timeframes.mjs`, `scripts/test-timeframes.mjs`
- Results: `ml/results/timeframes_10m.json` (15m/30m bhi),
  `timeframes_combos.json`, `verify_tf.json`, `backtest/forex-timeframes.json`
- Data: `ml/data/tf/` (meta `meta_tf.json`, `meta_1h.json`). Puranay
  `data/*_5m.csv` ko nahi chhera, kyunke shipped 5m model unhi par train hai.
  `export_model.py` ko `__main__` guard lagaya hai, warna usay import karna 1m/5m
  ko dobara train kar deta tha — hashes check kiye, models bilkul wohi hain jo
  deploy copy mein hain.

Aagay ka sab se qeemti kaam bara model nahi hai, behtar data hai. 82 din ek hi
macro regime hai, aur 30m ka sample is liye chhota hai. Live signals ko outcome
ke saath log karna, aur kuch hafton baad in numbers ko bot ki apni history se
milaana, kisi bhi naye threshold se zyada bata dega.
