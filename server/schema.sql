-- Message board: one row per post. Apply with `npm run db:local` / `npm run db:remote`.
CREATE TABLE IF NOT EXISTS posts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  text TEXT NOT NULL,
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL, -- unix ms
  ip_hash TEXT NOT NULL        -- for rate limiting only; never returned
);
CREATE INDEX IF NOT EXISTS posts_ip_time ON posts (ip_hash, created_at);
