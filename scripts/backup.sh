#!/usr/bin/env bash
# Nightly encrypted database backup to R2 (message bodies are already in R2, encrypted).
#
#   Host crontab:  41 2 * * * /opt/tbi-mail/scripts/monitor.sh backup /opt/tbi-mail/scripts/backup.sh
#
# The dump is streamed through the same rclone "crypt" remote as mail blobs, so it
# is encrypted with the company-held key before leaving the server.
set -euo pipefail # pipefail: a pg_dump that fails halfway must fail the backup
cd "$(dirname "$0")/../deploy"
stamp=$(date -u +%Y-%m-%dT%H%M%SZ)
keep_days=${KEEP_DAYS:-30}
min_bytes=${MIN_DUMP_BYTES:-1000}

for db in stalwart tbi; do
  file="r2crypt:backups/$db/$db-$stamp.dump"
  if ! docker compose exec -T postgres pg_dump -U postgres --format=custom --compress=6 "$db" |
    docker compose exec -T blobcrypt rclone -q rcat "$file"; then
    # rcat has uploaded whatever arrived before the failure: do not keep it as a backup.
    docker compose exec -T blobcrypt rclone -q deletefile "$file" >/dev/null 2>&1 || true
    echo "backup of $db FAILED" >&2
    exit 1
  fi
  size=$(docker compose exec -T blobcrypt rclone -q lsl "$file" | awk '{ print $1; exit }')
  if [ "${size:-0}" -lt "$min_bytes" ]; then
    echo "backup of $db FAILED: the stored dump has ${size:-no} bytes" >&2
    exit 1
  fi
  echo "$db: $size bytes"
done

# Only after both dumps are stored: old backups are never removed by a failing run.
docker compose exec -T blobcrypt rclone -q delete --min-age "${keep_days}d" r2crypt:backups/
echo "backup $stamp ok"
