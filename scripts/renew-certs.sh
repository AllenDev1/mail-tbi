#!/bin/sh
# TLS certificate for MAIL_HOSTNAME, shared by Nginx (HTTPS) and Stalwart (SMTP/IMAP).
#
#   First issue (before Nginx has ever started):  scripts/renew-certs.sh init
#   Renewal (host crontab, daily):                 17 3 * * * /opt/tbi-mail/scripts/renew-certs.sh
set -eu
cd "$(dirname "$0")/../deploy"
. ./.env

# Stalwart runs as uid/gid 2000 and certbot writes root-only files, so give that
# group read access (the key never leaves the server; Nginx reads it as root).
grant_stalwart() {
  docker compose run --rm --entrypoint sh certbot -c \
    'chgrp 2000 /etc/letsencrypt && chmod g+x /etc/letsencrypt &&
     chgrp -R 2000 /etc/letsencrypt/live /etc/letsencrypt/archive &&
     chmod -R g+rX /etc/letsencrypt/live /etc/letsencrypt/archive'
}

# ECDSA P-384: NSA guidance (Dec 2026) asks to move off 256-bit curves. It is
# certbot's current default, pinned here so a future default cannot change it.
# Given on renewal too, so an older P-256 certificate switches at its next renewal.
key="--key-type ecdsa --elliptic-curve secp384r1"

if [ "${1:-}" = "init" ]; then
  docker compose run --rm -p 80:80 certbot certonly --standalone $key \
    --cert-name mail -d "$MAIL_HOSTNAME" --agree-tos --register-unsafely-without-email --non-interactive
  grant_stalwart
  exit 0
fi

before=$(docker compose run --rm --entrypoint sh certbot -c 'sha256sum /etc/letsencrypt/live/mail/fullchain.pem' | cut -c1-64)
docker compose run --rm certbot renew $key --webroot -w /var/www/acme --quiet
after=$(docker compose run --rm --entrypoint sh certbot -c 'sha256sum /etc/letsencrypt/live/mail/fullchain.pem' | cut -c1-64)

if [ "$before" != "$after" ]; then
  grant_stalwart
  docker compose exec nginx nginx -s reload
  # Stalwart reads the certificate files at start; a restart takes ~2 s and clients retry.
  docker compose restart stalwart
fi
