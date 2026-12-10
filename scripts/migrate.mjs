// Database migration for the Netlify deployment (`npm run migrate`).
//
// Reads TURSO_DATABASE_URL / TURSO_AUTH_TOKEN from a local `.env` file
// (same values you put in Netlify) and runs `db/schema.sql` against Turso.
// Local test ke liye TURSO_DATABASE_URL=file:./test.db bhi chalega.
//
// NOTE: Ye script sirf un logon ke liye hai jo terminal use kar sakte
// hain. Aasan tareeqa: Turso dashboard mein database kholo > SQL editor
// mein `db/schema.sql` ka poora content paste karo > Run. Dono ka
// nateeja ek hi hai — do tables (signal_log, member_keys) ban jati hain.

import { readFileSync, existsSync } from "node:fs";
import { createClient } from "@libsql/client";

function loadEnv() {
  if (!existsSync(".env")) return;
  for (const line of readFileSync(".env", "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] == null) {
      process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
    }
  }
}

loadEnv();

const url = process.env.TURSO_DATABASE_URL ?? "";
const authToken = process.env.TURSO_AUTH_TOKEN ?? "";
if (!url) {
  console.error("TURSO_DATABASE_URL nahi mili. Pehle .env file banao (.env.example dekho).");
  process.exit(1);
}

const sql = readFileSync(new URL("../db/schema.sql", import.meta.url), "utf8");
// Strip full-line `--` comments FIRST (the file starts with a comment
// block — filtering after splitting would drop the first CREATE TABLE).
const statements = sql
  .split("\n")
  .filter((line) => !line.trim().startsWith("--"))
  .join("\n")
  .split(";")
  .map((s) => s.trim())
  .filter(Boolean);

const client = createClient({ url, authToken: authToken || undefined });
for (const stmt of statements) {
  await client.execute(stmt);
  console.log("OK:", stmt.slice(0, 60).replace(/\s+/g, " "));
}
console.log(`Migration done: ${statements.length} statements run.`);
