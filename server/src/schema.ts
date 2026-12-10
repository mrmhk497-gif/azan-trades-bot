// Drizzle schema for this space.
//
// signal_log: one row per distinct live BUY/SELL signal the bot emitted
// (keyed by symbol + interval + the closed candle's open time). The outcome
// column is filled in on a later poll once the signal's target candle has
// closed: "win" when that candle closed in the signal direction, else "loss".

import { integer, real, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const signalLog = sqliteTable("signal_log", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  symbol: text("symbol").notNull(),
  interval: text("interval").notNull(),
  candleTime: integer("candle_time").notNull(), // ms epoch, open time of the signal candle
  direction: text("direction", { enum: ["BUY", "SELL"] }).notNull(),
  entryPrice: real("entry_price").notNull(),
  confidence: integer("confidence").notNull(),
  outcome: text("outcome", { enum: ["win", "loss", "pending"] })
    .notNull()
    .default("pending"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// member_keys: har person ki apni access key (admin panel se banti hai).
// device_id pehli kamyab login par bandh jata hai — doosra device usi key
// se login nahi kar sakta jab tak admin device reset na kare.
// DEMO key (is_demo = 1): kisi device se nahi bandhti — har device par
// chalti hai — aur expires_at guzarne par khud band ho jati hai.
export const memberKeys = sqliteTable("member_keys", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  label: text("label").notNull(),
  keyCode: text("key_code").notNull(),
  status: text("status", { enum: ["active", "revoked"] }).notNull().default("active"),
  deviceId: text("device_id"),
  useCount: integer("use_count").notNull().default(0),
  lastUsedAt: integer("last_used_at", { mode: "timestamp_ms" }),
  isDemo: integer("is_demo").notNull().default(0),
  expiresAt: integer("expires_at", { mode: "timestamp_ms" }),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// visits: visit counter + login record (Admin Panel stats ke liye).
// kind 'visit' = lock screen khuli (aik device ki aik din mein sirf aik
// ginti hoti hai — dedupe server par hoti hai); kind 'login' = kamyab
// key check (admin ya member). created_at plain ms epoch hai taake PKT
// din ki ginti seedha number comparison se ho.
export const visits = sqliteTable("visits", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  kind: text("kind", { enum: ["visit", "login"] }).notNull(),
  deviceId: text("device_id"),
  createdAt: integer("created_at").notNull(),
});
