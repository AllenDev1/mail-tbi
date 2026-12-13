#!/usr/bin/env bash
# Runs a scheduled job and reports it to Healthchecks (healthchecks.io, or a
# self-hosted Healthchecks): a "start" ping, then the job's exit code with the
# end of its output. Healthchecks emails you when a job fails, and also when
# one does not report on time: the server is down, or cron stopped.
#
#   Host crontab:  41 2 * * * /opt/tbi-mail/scripts/monitor.sh backup /opt/tbi-mail/scripts/backup.sh
#
# MONITOR_PING_URL in deploy/.env is the project's ping URL with its ping key,
# such as https://hc-ping.com/<ping-key>. Each job reports to <url>/<name>; the
# check is created on its first ping. Without the URL, the job runs unmonitored.
set -uo pipefail
name=${1:?usage: monitor.sh <check-name> <command> [args...]}
shift
[ $# -gt 0 ] || { echo "usage: monitor.sh <check-name> <command> [args...]" >&2; exit 2; }

root=$(cd "$(dirname "$0")/.." && pwd)
url=${MONITOR_PING_URL-}
if [ -z "$url" ] && [ -f "$root/deploy/.env" ]; then
  url=$(sed -n 's/^MONITOR_PING_URL=//p' "$root/deploy/.env" | tail -1)
fi
url=${url%\"}; url=${url#\"}; url=${url%/}

# A failed ping must never fail or hold up the job itself.
ping() {
  [ -n "$url" ] || return 0
  curl -fsS -m 10 --retry 3 -o /dev/null "$@" || echo "monitor.sh: could not reach Healthchecks" >&2
}

ping "$url/$name/start?create=1"
log=$(mktemp)
trap 'rm -f "$log"' EXIT
"$@" >"$log" 2>&1
code=$?
cat "$log" # also to cron's own output
# Healthchecks keeps up to 100 kB of the body and shows it in the alert.
tail -c 100000 "$log" | ping --data-binary @- "$url/$name/$code?create=1"
exit "$code"
