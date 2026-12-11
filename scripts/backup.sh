#!/bin/sh
# Nightly encrypted database backup to R2 (message bodies are already in R2, encrypted).
#
#   Host crontab:  41 2 * * * /opt/tbi-mail/scripts/backup.sh
#
# The dump is streamed through the same rclone "crypt" remote as mail blobs, so it
# is encrypted with the company-held key before leaving the server.
set -eu
cd "$(dirname "$0")/../deploy"
stamp=$(date -u +%Y-%m-%dT%H%M%SZ)
keep_days=${KEEP_DAYS:-30}

for db in stalwart tbi; do
  docker compose exec -T postgres pg_dump -U postgres --format=custom --compress=6 "$db" \
  | docker compose exec -T blobcrypt rclone rcat "r2crypt:backups/$db/$db-$stamp.dump"
done

docker compose exec -T blobcrypt rclone delete --min-age "${keep_days}d" r2crypt:backups/
echo "backup $stamp ok"
