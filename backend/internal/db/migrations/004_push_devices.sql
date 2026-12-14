-- Phones that receive push notifications of new mail. Each belongs to the
-- session that registered it: when that session ends (sign out, sign out
-- everywhere, password change, expiry, account removed), its row goes too and
-- the phone stops getting notifications.
CREATE TABLE push_devices (
    token        TEXT PRIMARY KEY,               -- APNs device token or FCM registration token
    platform     TEXT        NOT NULL,           -- 'ios' | 'android'
    login        TEXT        NOT NULL,
    session_hash BYTEA       NOT NULL REFERENCES sessions (token_hash) ON DELETE CASCADE,
    -- iOS only: the token came from a development build, so it works only
    -- with Apple's sandbox push server. Learned on the first send.
    sandbox      BOOLEAN     NOT NULL DEFAULT FALSE,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX push_devices_login_idx ON push_devices (lower(login));
CREATE INDEX push_devices_session_idx ON push_devices (session_hash);
