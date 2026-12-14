-- A phone can be signed in to several accounts at once. It registers its
-- token once per session, so each account's mail reaches it, and every row
-- still goes when its session ends.
ALTER TABLE push_devices DROP CONSTRAINT push_devices_pkey;
ALTER TABLE push_devices ADD PRIMARY KEY (token, session_hash);
-- An opaque name the app gave the account (not the address), sent back in
-- each notification so a tap opens the account the mail arrived in.
ALTER TABLE push_devices ADD COLUMN account TEXT NOT NULL DEFAULT '';
CREATE INDEX push_devices_token_idx ON push_devices (token);
