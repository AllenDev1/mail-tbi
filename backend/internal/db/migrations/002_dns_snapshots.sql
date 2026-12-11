-- DNS records saved before the API replaced them (MX at cut-over), so the
-- change can be undone with one click.
CREATE TABLE dns_snapshots (
    id          BIGSERIAL PRIMARY KEY,
    domain      TEXT        NOT NULL,
    kind        TEXT        NOT NULL,           -- 'mx'
    records     JSONB       NOT NULL,           -- Cloudflare records as they were
    created_by  TEXT        NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    restored_at TIMESTAMPTZ
);
CREATE INDEX dns_snapshots_domain_idx ON dns_snapshots (domain, kind, created_at DESC);
