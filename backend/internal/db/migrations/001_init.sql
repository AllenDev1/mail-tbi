-- Sessions for the web and mobile apps. Only a SHA-256 of the token is stored.
CREATE TABLE sessions (
    token_hash   BYTEA PRIMARY KEY,
    login        TEXT        NOT NULL,           -- Stalwart login (usually the primary address)
    display_name TEXT        NOT NULL DEFAULT '',
    is_admin     BOOLEAN     NOT NULL DEFAULT FALSE,
    client       TEXT        NOT NULL,           -- 'web' | 'mobile'
    user_agent   TEXT        NOT NULL DEFAULT '',
    ip           TEXT        NOT NULL DEFAULT '',
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at   TIMESTAMPTZ NOT NULL
);
CREATE INDEX sessions_login_idx ON sessions (login);
CREATE INDEX sessions_expires_idx ON sessions (expires_at);

-- PostgreSQL job queue (FOR UPDATE SKIP LOCKED). No Redis needed.
CREATE TABLE jobs (
    id           BIGSERIAL PRIMARY KEY,
    kind         TEXT        NOT NULL,
    payload      JSONB       NOT NULL DEFAULT '{}',
    status       TEXT        NOT NULL DEFAULT 'queued', -- queued | running | done | failed
    run_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    attempts     INT         NOT NULL DEFAULT 0,
    max_attempts INT         NOT NULL DEFAULT 5,
    locked_by    TEXT,
    locked_at    TIMESTAMPTZ,
    last_error   TEXT,
    dedupe_key   TEXT,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    finished_at  TIMESTAMPTZ
);
CREATE INDEX jobs_ready_idx ON jobs (run_at) WHERE status = 'queued';
CREATE UNIQUE INDEX jobs_dedupe_idx ON jobs (dedupe_key) WHERE status IN ('queued', 'running');

-- Who did what in the admin console.
CREATE TABLE audit_log (
    id         BIGSERIAL PRIMARY KEY,
    actor      TEXT        NOT NULL,
    action     TEXT        NOT NULL,
    target     TEXT        NOT NULL DEFAULT '',
    detail     JSONB       NOT NULL DEFAULT '{}',
    ip         TEXT        NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX audit_log_created_idx ON audit_log (created_at DESC);

-- Latest DNS health per hosted domain (filled by the dns.check job).
CREATE TABLE domain_health (
    domain     TEXT PRIMARY KEY,
    report     JSONB       NOT NULL,
    checked_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
