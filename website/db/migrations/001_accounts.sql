-- Lasso accounts: people, where they are signed in, the codes emailed to them,
-- the one-time grants that sign a desktop app in, and a short audit trail.
-- Secrets are never stored: passwords as scrypt hashes, every token and code
-- as the hex of its SHA-256.

CREATE TABLE users (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email             text NOT NULL UNIQUE CHECK (email = lower(email) AND length(email) BETWEEN 3 AND 254),
  name              text NOT NULL DEFAULT '' CHECK (length(name) <= 80),
  -- scrypt$<log2 N>$<r>$<p>$<salt>$<hash>; null for an account made without a password (later: Apple or Google).
  password_hash     text,
  -- Null until the person proves the address with a code. An unverified account belongs to no one yet.
  email_verified_at timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);

-- One row per signed-in browser or app. The token itself is only ever in the
-- cookie or the app's keychain; a stolen table cannot sign anyone in.
CREATE TABLE sessions (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  token_hash   text NOT NULL UNIQUE,
  kind         text NOT NULL CHECK (kind IN ('web', 'app')),
  client_id    text CHECK (client_id IS NULL OR length(client_id) <= 40),
  device_name  text CHECK (device_name IS NULL OR length(device_name) <= 80),
  country      text CHECK (country IS NULL OR length(country) <= 8),
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL
);
CREATE INDEX sessions_user ON sessions (user_id);
CREATE INDEX sessions_expiry ON sessions (expires_at);

-- The six-digit codes emailed to confirm an address or reset a password.
-- A new code for the same address and purpose replaces the old one.
CREATE TABLE email_codes (
  email         text NOT NULL,
  purpose       text NOT NULL CHECK (purpose IN ('verify', 'reset')),
  code_hash     text NOT NULL,
  attempts_left integer NOT NULL CHECK (attempts_left >= 0),
  expires_at    timestamptz NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (email, purpose)
);

-- A desktop app signs in through the browser (RFC 8252, with PKCE): the site
-- hands its loopback address a code, good once and for a few minutes, which
-- the app trades for a session of its own.
CREATE TABLE app_grants (
  code_hash      text PRIMARY KEY,
  user_id        uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  client_id      text NOT NULL,
  redirect_uri   text NOT NULL,
  code_challenge text NOT NULL,
  expires_at     timestamptz NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now()
);

-- Fixed-window counters: sign-ins per address and per network, codes per address.
CREATE TABLE rate_limits (
  bucket       text NOT NULL,
  window_start timestamptz NOT NULL,
  hits         integer NOT NULL DEFAULT 0,
  PRIMARY KEY (bucket, window_start)
);

-- What happened to an account, for the person and for support: never passwords, codes or tokens.
CREATE TABLE account_events (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  kind       text NOT NULL,
  session_id uuid,
  country    text,
  at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX account_events_user ON account_events (user_id, at DESC);
