-- Seyyah D1 schema. Apply with: npx wrangler d1 execute seyyah --remote --file worker/schema.sql
CREATE TABLE IF NOT EXISTS users (
  id         TEXT    PRIMARY KEY,
  handle     TEXT    NOT NULL UNIQUE,
  salt       TEXT    NOT NULL,
  hash       TEXT    NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token      TEXT    PRIMARY KEY,
  user_id    TEXT    NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
CREATE TABLE IF NOT EXISTS ratings (
  user_id    TEXT    NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  cid        TEXT    NOT NULL,
  city       TEXT    NOT NULL DEFAULT '',
  country    TEXT    NOT NULL DEFAULT '',
  visited    TEXT    NOT NULL DEFAULT '',
  doku       INTEGER NOT NULL CHECK (doku BETWEEN 1 AND 10),
  gastro     INTEGER NOT NULL CHECK (gastro BETWEEN 1 AND 10),
  guven      INTEGER NOT NULL CHECK (guven BETWEEN 1 AND 10),
  fiyat      INTEGER NOT NULL CHECK (fiyat BETWEEN 1 AND 10),
  ulasim     INTEGER NOT NULL CHECK (ulasim BETWEEN 1 AND 10),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, cid)
);
CREATE INDEX IF NOT EXISTS ratings_city ON ratings(cid);
