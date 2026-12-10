# Azan Trades Bot — Netlify par Live Karne ka Guide

Ye folder **Azan Trades Bot** ka Netlify-ready copy hai — wohi bot jo
aapke paas pehle se hai (dark + gold design, lock screen, BINARY/FOREX
mode, 21 live pairs, 17 strategies, SB PAIRS SCAN KARO, Settings ke
andar Admin Panel, per-person device-bound keys). Is folder se bot
**Netlify ke FREE plan** par live ho jayega, jaise
`https://azan-trades-bot.netlify.app` (free subdomain, koi paisa nahi).

> **Zaroori:** Ye sirf tayyari hai — abhi kuch deploy NAHI hua. Neeche
> wale steps aapko khud karne hain. Har step mein jo cheez likhni hai,
> wo aap khud likhenge — is folder mein **koi asal key, password ya
> token nahi likha**.

---

## Pehle ye samajh lo

| Cheez | Kya hota hai |
|---|---|
| **Netlify** | Website ko internet par live karne ki free service. Bot yahin chalega. Aapka Netlify account (team `azan-trades`) pehle se ready hai. |
| **Turso** | Bot ka database (member keys + signal log). Free tier kaafi hai. |
| **GitHub** | Is folder ko rakhne ki jagah — Netlify wahi se code uthata hai. |
| **ADMIN_KEY** | Aapki PERSONAL admin key — sirf aapko pata hai. Netlify mein aap khud likhenge. |

**Kya fresh start hoga:** Naye deployment par member keys aur signal
log khaali honge — purani keys nahi aayengi. Aap naye Admin Panel se
dobara member keys banayenge (2 minute ka kaam). Bot ka behaviour
waisa hi hai: 21 pairs, 17 strategies, band candle par signal, no
repaint, no OTC, 1m/5m only.

---

## Step 0 — Kya chahiye (sab free)

1. Ek Gmail account (aapke paas hai).
2. GitHub account (free) — https://github.com par "Sign up".
3. Turso account (free) — https://turso.tech par "Sign up" (GitHub se
   sign in kar sakte hain).
4. Netlify account — aapka ready hai (team `azan-trades`).

---

## Step 1 — Turso par database banao (5 minute)

1. https://turso.tech kholo aur sign in karo.
2. Dashboard mein **Create Database** par click karo.
3. Database ka naam likho: `azan-trades-bot`
4. Location: jo bhi nazdeek ho (jaise `Singapore` ya `Frankfurt`) —
   koi bhi chalega. **Create** dabao.
5. Database khul jaye to upar **URL** nazar aayega — ye kuch aisa
   hoga: `libsql://azan-trades-bot-....turso.io`. Ise copy karke
   kahin safe likh lo (Notepad mein). Ye `TURSO_DATABASE_URL` hai.
6. Usi page par **Create Token** (ya "Generate Token") par click karo
   — jo lamba token mile, use bhi copy karke safe likh lo. Ye
   `TURSO_AUTH_TOKEN` hai.
7. **Tables abhi mat banao** — wo Step 4 mein banengi.

## Step 2 — Is folder ko GitHub par dalo (10 minute)

1. https://github.com kholo, sign in karo, upar **+ (New repository)**
   par click karo.
2. Repository name: `azan-trades-bot` — **Public** rakho (free plan
   par Netlify ko public repo chahiye hota hai; code mein koi secret
   nahi hai). **Create repository** dabao.
3. Naye repo page par **"uploading an existing file"** link par click
   karo (ya "Add file" > "Upload files").
4. Apne computer se is folder ki **files upload karo**:
   - `client/`, `db/`, `netlify/`, `scripts/`, `server/` folders
   - `package.json`, `package-lock.json`, `tsconfig.json`,
     `netlify.toml`, `.env.example`, `.gitignore`, `README.md`
   - ⚠️ **`node_modules/` folder aur `public/` folder upload MAT
     karo** — ye bohat bade hain aur zaroori nahi (Netlify khud
     install karega). Agar aapke paas ye folders nazar aa rahe hain
     to unko chhor do.
   - ⚠️ **`.env` naam ki file upload MAT karo** (is folder mein hai
     hi nahi — sirf `.env.example` hai, wo theek hai).
5. Neeche **Commit changes** dabao. Files GitHub par aa jayengi.

## Step 3 — Netlify par site banao + env vars (10 minute)

1. https://app.netlify.com kholo (aapki team `azan-trades`).
2. **Add new site > Import an existing project** par click karo.
3. **GitHub** chuno, apna `azan-trades-bot` repo dhoondho aur
   **Import** dabao.
4. **Site settings** page par (deploy settings):
   - **Build command:** `npm run build` (pehle se likha hoga; na ho
     to ye likh do).
   - **Publish directory:** `public` (na ho to ye likh do).
   - **Functions directory:** `netlify/functions` (na ho to ye likh
     do).
   - Ye teeno `netlify.toml` file mein bhi likhe hain — Netlify khud
     utha lega.
5. **Environment Variables** section mein ye TEEN variables ek-ek
   karke add karo (Key likho, Value likho, **Add** dabao):
   - `TURSO_DATABASE_URL` = Step 1 mein copy kiya hua URL
     (`libsql://...turso.io`)
   - `TURSO_AUTH_TOKEN` = Step 1 mein copy kiya hua token
   - `ADMIN_KEY` = **aapki personal admin key** — wohi jo Admin
     Panel kholti hai. Ye aap khud type karenge; kisi ko mat
     batana, aur is README ya GitHub mein kahin mat likhna.
6. **Deploy site** (ya **Deploy `azan-trades-bot`**) dabao. Pehli
   build 1–3 minute legi. Neeche logs mein `Client build done`
   dikhe to build kamyab hai.
7. Deploy complete hote hi Netlify aapko live link dega, jaise:
   `https://azan-trades-bot.netlify.app` — ye aapka **free public
   link** hai. (Site ka naam badalna ho to Netlify mein Site
   settings > Site details > Change site name se badal sakte hain
   — link bhi waisa hi banega.)

## Step 4 — Database tables banao (2 minute)

1. Turso dashboard kholo, apna `azan-trades-bot` database kholo.
2. Left side **SQL Editor** (ya "Console") par click karo.
3. Is folder ki `db/schema.sql` file kholo, uska **poora content**
   copy karo, SQL editor mein paste karo, aur **Run** dabao.
4. `signal_log` aur `member_keys` — dono tables ban jayengi. (Agar
   "already exists" likha aaye to theek hai — matlab tables pehle se
   hain.)
5. Terminal use kar sakte hain to iska doosra tareeqa bhi hai:
   `.env` file banao (`.env.example` ko copy karke, asal values
   bharo) aur `npm run migrate` chalao — nateeja ek hi hai.

## Step 5 — Live bot check karo

1. Live link kholo (`https://azan-trades-bot.netlify.app`).
2. **Lock screen** aani chahiye — apni **ADMIN_KEY** likho. Bot
   khulna chahiye (signals + scan).
3. Upar **⚙ gear (Settings)** kholo → **Admin Panel — Keys** dikhna
   chahiye.
4. Wahan ek test member key banao (naam: `Test`) — key ban jaye to
   Admin Panel theek hai.
5. **BINARY** mode select karo, pair `EUR/USD`, timeframe `1m`,
   **GENERATE SIGNAL** dabao — kuch seconds mein live signal aana
   chahiye (CALL ya PUT, trade candle + countdown ke saath).
6. **FOREX** mode mein bhi check karo — Entry, Stop Loss, Take
   Profit, R:R dikhna chahiye.
7. Sab theek ho to bot live hai! Ab asal member keys banao aur
   community ko unki apni key privately bhejo (WhatsApp DM).

---

## Baad mein update karna ho to

- Is folder mein koi change karni ho to GitHub repo mein wahi file
  update karo (web se edit ya dobara upload) — Netlify khud naya
  deploy kar dega (auto-deploy). Dobara Step 3 nahi karna.
- Member keys aur signal log Netlify deploy se delete NAHI hote — wo
  Turso database mein safe rehte hain.

## Free plan ki had (zaroori)

- **Netlify free (Starter):** har signal request zyada se zyada 10
  second mein poori hoti hai. Aam tor par Yahoo/Coinbase 1–3 second
  mein jawab dete hain, to theek hai. Kabhi-kabhi slow ho to signal
  fail ho sakta hai — dobara **GENERATE SIGNAL** dabao, ban jayega.
  Scan mode 21 pairs ke liye 21 alag requests bhejta hai — free
  plan par ye bhi chalta hai, bas thoda waqt lag sakta hai.
- **Turso free:** member keys + signal log bohat chhote tables hain
  — free tier aaram se kaafi hai.
- Agar community bohat bari ho jaye (rozana hazaaron signals) to
  Netlify/Turso paid plan maang sakte hain — chhoti community ke liye
  free hi kaafi hai.

## Agar kuch ghalat ho (troubleshooting)

| Masla | Kya karo |
|---|---|
| Netlify build fail | Netlify > Site > Deploys > failed deploy > **Deploy log** kholo. Aam wajah: `node_modules` upload ho gaya (Step 2 dobara check karo) ya Build Command ghalat hai (`npm run build` hona chahiye). |
| Site khulti hai, signal par "Database tayyar nahi hai" | Env vars check karo: Netlify > Site settings > Environment variables — teeno naam bilkul sahi hone chahiye (spelling + `libsql://` wala URL). Badalne ke baad **Redeploy** karo (Deploys > ... > Redeploy). |
| Signal par "no such table" | Step 4 dobara karo — `db/schema.sql` Turso SQL editor mein run karo. |
| Admin key se login nahi ho raha | Netlify mein `ADMIN_KEY` ki value dobara check karo — khaali space ya ghalat harf to nahi. Badlo to Redeploy karo. |
| "Key accept nahi hui" (member key) | Member key sahi likhi? Device wahi hai jis par pehle login hua tha? Naya phone ho to Admin Panel se us key ka **device reset** karo. |
| Signal timeout / "Data load nahi hua" | Internet slow ya Yahoo/Coinbase busy — 30 second ruk kar dobara try karo. Weekend par forex market band hota hai to "Market band" warning aati hai — ye normal hai. |
| Live link par purana version dikhe | Netlify > Deploys mein dekho — latest deploy "Published" hai ya nahi. Browser mein hard refresh karo (Ctrl+Shift+R). |
| Function error / 502 on signal | Netlify > Functions mein `actions` function ka log dekho. Aam wajah: env vars missing hain ya Turso token expire ho gaya — token dobara banao aur env var update karo. |

---

## Is folder mein kya hai

- `netlify/functions/actions.ts` — Netlify Function (saari bot actions:
  verifyKey, getSignal, scanPair, admin key actions). Client isko
  `/.netlify/functions/actions` par call karta hai.
- `netlify.toml` — Netlify settings (build command, publish folder,
  functions folder, 10s function limit).
- `server/src/actions.ts` — signal engine (21 pairs, 17 strategies,
  backtest, forex plan) — behaviour waisa hi hai jaisa artifact mein tha.
- `server/src/schema.ts`, `server/src/db.ts` — database schema (Drizzle)
  aur Turso connection.
- `client/` — wohi dark+gold UI (React): lock screen, BINARY/FOREX
  selector, signal card, chart, scan mode, Settings > Admin Panel.
- `db/schema.sql` — dono tables banane ka SQL.
- `scripts/build-client.mjs` — Netlify build (`npm run build`).
- `scripts/migrate.mjs` — terminal se migration (`npm run migrate`).
- `.env.example` — env vars ka template (PLACEHOLDER values only).
