// Database connection for the Netlify deployment (Turso — libSQL/SQLite).
//
// The artifact used a local SQLite file (app.db). On Netlify there is no
// persistent local disk, so the same Drizzle SQLite schema runs on Turso's
// free tier instead — same SQL dialect, so `server/src/schema.ts` is
// unchanged. Connection is lazy: the client is only created on the first
// query, so importing this module never throws when env vars are missing
// (the error surfaces on the first DB call instead, with a clear message).

import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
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
