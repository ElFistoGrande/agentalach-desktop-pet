-- Upvotes (and telling authors about them), for a database made before them.
ALTER TABLE posts ADD COLUMN votes INTEGER NOT NULL DEFAULT 0;
ALTER TABLE posts ADD COLUMN author TEXT;
CREATE INDEX IF NOT EXISTS posts_author ON posts (author);
CREATE TABLE IF NOT EXISTS votes (
  post_id INTEGER NOT NULL,
  voter TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  ip_hash TEXT NOT NULL,
  PRIMARY KEY (post_id, voter)
);
CREATE INDEX IF NOT EXISTS votes_ip_time ON votes (ip_hash, created_at);
