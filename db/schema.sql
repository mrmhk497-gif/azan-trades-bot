-- Azan Trades Bot — database schema (final state).
-- Turso dashboard ke SQL editor mein poora paste karke run karo,
-- ya `npm run migrate` chalao (us ke liye .env mein Turso values hon).
-- Dono tables chhoti hain: member_keys (users ki keys) aur signal_log
-- (live signals ka record). Tables khaali shuru hoti hain — member keys
-- Azan naye Admin Panel se dobara banayega.

CREATE TABLE IF NOT EXISTS signal_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  symbol TEXT NOT NULL,
  interval TEXT NOT NULL,
  candle_time INTEGER NOT NULL,
  direction TEXT NOT NULL,
  entry_price REAL NOT NULL,
  confidence INTEGER NOT NULL,
  outcome TEXT NOT NULL DEFAULT 'pending',
  created_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS signal_log_key ON signal_log (symbol, interval, candle_time);

CREATE TABLE IF NOT EXISTS member_keys (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  label TEXT NOT NULL,
  key_code TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  device_id TEXT,
  use_count INTEGER NOT NULL DEFAULT 0,
  last_used_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS member_keys_key_code ON member_keys (key_code);

-- visits: visit counter + login record (Admin Panel stats ke liye).
-- kind 'visit' = lock screen khuli; kind 'login' = kamyab key check.
-- created_at ms epoch hai (PKT din ki ginti ke liye).
CREATE TABLE IF NOT EXISTS visits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  device_id TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS visits_kind_created ON visits (kind, created_at);
CREATE INDEX IF NOT EXISTS visits_device_kind_created ON visits (device_id, kind, created_at);
