-- One row per message. The recording itself is in R2 under `audio/<id>`.
-- No IP address or user agent is stored.
CREATE TABLE feedback (
  id          TEXT PRIMARY KEY,            -- made by the sender, so a retry is the same row
  ts          INTEGER NOT NULL,            -- unix seconds, UTC
  text        TEXT,
  email       TEXT,
  details     TEXT,                        -- JSON, allowlisted keys
  audio_type  TEXT,                        -- NULL when nothing was recorded
  transcript  TEXT,
  attempts    INTEGER NOT NULL DEFAULT 0,  -- deliveries started
  claimed_at  INTEGER NOT NULL DEFAULT 0,  -- when the last one started
  emailed_at  INTEGER
);

-- How many transcriptions and emails each UTC day has used.
CREATE TABLE usage (
  day   TEXT NOT NULL,
  kind  TEXT NOT NULL,
  n     INTEGER NOT NULL,
  PRIMARY KEY (day, kind)
);
