// Database connection for the Netlify deployment (Turso — libSQL/SQLite).
//
// The artifact used a local SQLite file (app.db). On Netlify there is no
// persistent local disk, so the same Drizzle SQLite schema runs on Turso's
// free tier instead — same SQL dialect, so `server/src/schema.ts` is
// unchanged. Connection is lazy: the client is only created on the first
// query, so importing this module never throws when env vars are missing
// (the error surfaces on the first DB call instead, with a clear message).
//
// IMPORTANT: use the pure-HTTP web client (`@libsql/client/web`), NOT the
// Node client (`@libsql/client`). The Node client statically requires the
// native `libsql` binding (`@libsql/linux-x64-gnu`), which Netlify's
// function bundler does not ship — the live function crashed at import
// with 502 Runtime.ImportModuleError and EVERY key/signal check failed
// with a network error (10 Dec 2026). The web client has no native
// dependency and speaks the same execute/batch interface drizzle needs;
// Turso is remote (libsql://) so all queries go over HTTP anyway.

import { createClient } from "@libsql/client/web";
import { drizzle } from "drizzle-orm/libsql/web";
import * as schema from "./schema";

let _db: ReturnType<typeof drizzle<typeof schema>> | null = null;

export function getDb() {
  if (_db) return _db;
  const url = process.env.TURSO_DATABASE_URL ?? "";
  const authToken = process.env.TURSO_AUTH_TOKEN ?? "";
  if (!url) {
    throw new Error(
      "Database tayyar nahi hai — TURSO_DATABASE_URL env var Netlify mein set nahi hai. README.md ka Step 3 dekho.",
    );
  }
  _db = drizzle(createClient({ url, authToken: authToken || undefined }), { schema });
  return _db;
}
