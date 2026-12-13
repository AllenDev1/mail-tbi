#!/usr/bin/env bash
# Checks the running server; exits 1 if anything is wrong. Runs every 5 minutes
# through monitor.sh, so a failure (or silence, when the server is down)
# reaches Healthchecks:
#
#   */5 * * * * /opt/tbi-mail/scripts/monitor.sh health /opt/tbi-mail/scripts/health.sh
#
# Checks: free disk space, every container running, HTTPS and the API (with its
# database), SMTP and IMAP answering, and the certificate each one presents not
# expiring within CERT_ALERT_DAYS. Ports are found with `docker compose port`,
# so the same script works on the dress-rehearsal stack.
#
# Settings (environment or deploy/.env): DISK_ALERT_PERCENT (default 85),
# CERT_ALERT_DAYS (default 14), HEALTH_INSECURE_TLS=1 (test CA only).
set -uo pipefail
cd "$(dirname "$0")/../deploy" || exit 1

setting() { # environment first, then deploy/.env, then the default
  local v=${!1-}
  [ -n "$v" ] || v=$(sed -n "s/^$1=//p" .env 2>/dev/null | tail -1)
  v=${v%\"}; v=${v#\"}
  echo "${v:-$2}"
}
host=$(setting MAIL_HOSTNAME "")
disk_max=$(setting DISK_ALERT_PERCENT 85)
cert_days=$(setting CERT_ALERT_DAYS 14)
insecure=$(setting HEALTH_INSECURE_TLS "")

failures=0
ok() { echo "ok    $*"; }
fail() { echo "FAIL  $*"; failures=$((failures + 1)); }
limit() { if command -v timeout >/dev/null; then timeout 20 "$@"; else "$@"; fi; }

[ -n "$host" ] || { echo "FAIL  MAIL_HOSTNAME is not set in deploy/.env"; exit 1; }
command -v openssl >/dev/null || fail "openssl is not installed on the host: certificates cannot be checked"

# ---- disk space, for the system and for Docker's volumes
seen=" "
for dir in / "$(docker info --format '{{.DockerRootDir}}' 2>/dev/null)"; do
  [ -d "$dir" ] || continue
  read -r mount used < <(df -P "$dir" | awk 'NR == 2 { sub("%", "", $5); print $6, $5 }')
  case $seen in *" $mount "*) continue ;; esac
  seen="$seen$mount "
  if [ "$used" -ge "$disk_max" ]; then
    fail "disk $mount is ${used}% full (alert at ${disk_max}%)"
  else
    ok "disk $mount ${used}% full"
  fi
done

# ---- containers
running=$(docker compose ps --status running --format '{{.Service}}' 2>&1)
for svc in postgres blobcrypt stalwart api nginx; do
  if grep -qx "$svc" <<<"$running"; then ok "container $svc running"; else fail "container $svc is not running"; fi
done

# Where a container port is published on this host, as host:port for a local connection.
published() {
  local p
  p=$(docker compose port "$1" "$2" 2>/dev/null | tail -1)
  [ -n "$p" ] || return 1
  p=${p/0.0.0.0:/127.0.0.1:}
  p=${p/\[::\]:/127.0.0.1:}
  echo "$p"
}

# The certificate a TLS service presents: fail if it is unreadable or expires soon.
cert() { # label host:port [s_client options]
  local label=$1 addr=$2 pem end
  shift 2
  command -v openssl >/dev/null || return
  pem=$(limit openssl s_client -connect "$addr" -servername "$host" "$@" </dev/null 2>/dev/null |
    openssl x509 2>/dev/null)
  if [ -z "$pem" ]; then
    fail "$label: no TLS certificate on $addr"
    return
  fi
  end=$(openssl x509 -noout -enddate <<<"$pem" | cut -d= -f2)
  if openssl x509 -noout -checkend $((cert_days * 86400)) <<<"$pem" >/dev/null; then
    ok "$label certificate valid until $end"
  else
    fail "$label certificate expires within $cert_days days ($end)"
  fi
}

# ---- web: HTTPS through Nginx to the API and its database
if addr=$(published nginx 443); then
  tls=()
  [ -n "$insecure" ] && tls=(-k)
  body=$(curl -sS -m 15 ${tls[@]+"${tls[@]}"} --resolve "$host:${addr##*:}:${addr%:*}" \
    "https://$host:${addr##*:}/api/health" 2>&1)
  if [[ $body == *'"status":"ok"'* ]]; then ok "HTTPS and API answer"; else fail "HTTPS/API on $addr: ${body:0:200}"; fi
  cert "HTTPS" "$addr"
else
  fail "Nginx publishes no HTTPS port"
fi

# ---- mail: an SMTP greeting on 25 and 587, and TLS on 25 (STARTTLS), 465 and 993
smtp_greeting() { # host:port
  (
    exec 3<>"/dev/tcp/${1%:*}/${1##*:}" || exit 1
    IFS= read -r -t 15 line <&3 || exit 1
    printf 'QUIT\r\n' >&3
    [[ $line == 220* ]]
  ) 2>/dev/null
}
for port in 25 587; do
  if addr=$(published stalwart "$port"); then
    if smtp_greeting "$addr"; then ok "SMTP $port answers"; else fail "SMTP $port ($addr) does not answer"; fi
  else
    fail "Stalwart publishes no port $port"
  fi
done
if addr=$(published stalwart 25); then cert "SMTP 25 (STARTTLS)" "$addr" -starttls smtp; fi
for port in 465 993; do
  if addr=$(published stalwart "$port"); then cert "Port $port" "$addr"; else fail "Stalwart publishes no port $port"; fi
done

if [ "$failures" -gt 0 ]; then
  echo "$failures problem(s) on $host"
  exit 1
fi
echo "all checks passed on $host"
