-- Message board. Apply to a new database with `npm run db:local` / `npm run db:remote`;
-- an existing one gets the files in migrations/ (`npm run migrate:remote`).
CREATE TABLE IF NOT EXISTS posts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  text TEXT NOT NULL,
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL, -- unix ms
  ip_hash TEXT NOT NULL,       -- for rate limiting only; never returned
  votes INTEGER NOT NULL DEFAULT 0,
  author TEXT                  -- the posting pet's id, to tell it about votes; never returned
);
CREATE INDEX IF NOT EXISTS posts_ip_time ON posts (ip_hash, created_at);
CREATE INDEX IF NOT EXISTS posts_author ON posts (author);

-- Upvotes: one per pet per post.
CREATE TABLE IF NOT EXISTS votes (
  post_id INTEGER NOT NULL,
  voter TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  ip_hash TEXT NOT NULL, -- rate limiting only
  PRIMARY KEY (post_id, voter)
);
CREATE INDEX IF NOT EXISTS votes_ip_time ON votes (ip_hash, created_at);
