-- Two-step sign-in (TOTP). The secret is sealed with AES-256-GCM using a key
-- derived from the server's service secret, so a database dump alone cannot
-- generate codes.
CREATE TABLE two_factor (
    login        TEXT PRIMARY KEY,              -- account's primary address
    secret       BYTEA       NOT NULL,          -- sealed TOTP secret
    enabled      BOOLEAN     NOT NULL DEFAULT FALSE,
    last_step    BIGINT      NOT NULL DEFAULT 0, -- last accepted time step (replay protection)
    recovery     TEXT[]      NOT NULL DEFAULT '{}', -- SHA-256 hex of unused recovery codes
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    enabled_at   TIMESTAMPTZ
);

-- A password-verified sign-in waiting for its second step.
CREATE TABLE login_challenges (
    token_hash BYTEA PRIMARY KEY,
    login      TEXT        NOT NULL,
    client     TEXT        NOT NULL,
    attempts   INT         NOT NULL DEFAULT 0,
    expires_at TIMESTAMPTZ NOT NULL
);

-- Whether the session was created (or later confirmed) with a second factor.
ALTER TABLE sessions ADD COLUMN mfa BOOLEAN NOT NULL DEFAULT FALSE;
