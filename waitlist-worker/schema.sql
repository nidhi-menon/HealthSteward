-- Waitlist signups. Only what the signup form collects, plus proof of consent.
CREATE TABLE IF NOT EXISTS waitlist (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  email           TEXT NOT NULL UNIQUE,          -- lowercased
  consent_version TEXT NOT NULL,                 -- which wording the person saw
  consented_at    TEXT NOT NULL                  -- ISO 8601, UTC
);

-- People who asked to be removed. Stores only a one-way hash, so a removed
-- person is not re-added if an old export is re-imported.
CREATE TABLE IF NOT EXISTS suppression (
  email_hash TEXT PRIMARY KEY,                   -- sha256(lowercased email)
  added_at   TEXT NOT NULL
);

-- How a signup arrived: the other site's host name, a link tag, and which form was used.
CREATE TABLE IF NOT EXISTS signup_source (
  email    TEXT PRIMARY KEY,                     -- matches waitlist.email
  referrer TEXT,
  source   TEXT,
  form     TEXT
);

-- Optional answers given after signup, with their own consent. Deleted by 2027-12-31 and on request.
CREATE TABLE IF NOT EXISTS answers (
  email           TEXT PRIMARY KEY,              -- matches waitlist.email
  role            TEXT,
  doctors         TEXT,
  systems         TEXT,
  plan            TEXT,
  early           TEXT,
  consent_version TEXT NOT NULL,
  consented_at    TEXT NOT NULL                  -- ISO 8601, UTC
);

-- One-time permission to send answers, given to the browser that just signed up.
CREATE TABLE IF NOT EXISTS answer_token (
  token_hash TEXT PRIMARY KEY,
  email      TEXT,                               -- NULL: answers will be discarded
  expires_at INTEGER NOT NULL                    -- Unix seconds
);

-- Short-lived anti-abuse counters (hashed IP + time window). Purged after a day.
CREATE TABLE IF NOT EXISTS rate_limit (
  key    TEXT NOT NULL,
  window INTEGER NOT NULL,
  count  INTEGER NOT NULL,
  PRIMARY KEY (key, window)
);
