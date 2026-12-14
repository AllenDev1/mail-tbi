#!/bin/sh
# Start (or reset with --reset) the local development stack and provision it.
# Creates deploy/.env.dev with throwaway encryption keys on first run.
set -eu
cd "$(dirname "$0")/../deploy"
compose="docker compose -f docker-compose.dev.yml --env-file .env.dev"

if [ ! -f .env.dev ]; then
  # The same pinned rclone image as the blobcrypt service.
  rclone=$(sed -n "s#^ *image: *\(rclone/rclone:.*\)\$#\1#p" docker-compose.dev.yml)
  p=$(docker run --rm "$rclone" obscure dev-crypt-password)
  s=$(docker run --rm "$rclone" obscure dev-crypt-salt)
  printf 'DEV_CRYPT_PASSWORD_OBSCURED=%s\nDEV_CRYPT_SALT_OBSCURED=%s\n' "$p" "$s" > .env.dev
fi
[ "${1:-}" = "--reset" ] && $compose down -v

wait_stalwart() {
  i=0
  until curl -sf -o /dev/null -u admin:devadmin-secret http://127.0.0.1:8080/jmap/session; do
    i=$((i + 1))
    if [ "$i" -gt 180 ]; then
      echo "Stalwart did not come up; see: $compose logs stalwart" >&2
      exit 1
    fi
    sleep 1
  done
}

$compose up -d --build postgres blobcrypt stalwart
echo "waiting for Stalwart..."
wait_stalwart

$compose run --rm --build provision --admin boss@tbi.test
$compose restart stalwart          # applies the blob-store change
wait_stalwart
$compose up -d --build api fakecf
port=$(sed -n 's/^ *DEV_API_PORT *= *\([0-9][0-9]*\) *$/\1/p' .env.dev)
echo "API on http://localhost:${DEV_API_PORT:-${port:-8000}} — now run: npm run dev:web (http://localhost:5199)"
