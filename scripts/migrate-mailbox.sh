#!/bin/sh
# Copy one mailbox from Zoho (or any IMAP host) into the new server with imapsync.
# Safe to re-run: imapsync skips messages already copied, so run it once early
# (bulk copy) and again right after the MX switch (catch-up).
#
#   scripts/migrate-mailbox.sh alice@thebrilliantideas.com
#
# Passwords are read from the terminal, never from arguments or shell history.
# For Zoho: enable IMAP for the user and use an app-specific password.
# Zoho's IMAP host is imap.zoho.com (or imappro.zoho.com for organisation accounts).
set -eu
user="$1"
src_host="${SRC_HOST:-imappro.zoho.com}"
dst_host="${DST_HOST:-mail.thebrilliantideas.com}"

printf 'Zoho password for %s: ' "$user"; stty -echo; read -r src_pw; stty echo; echo
printf 'New-server password for %s: ' "$user"; stty -echo; read -r dst_pw; stty echo; echo

pwfile1=$(mktemp); pwfile2=$(mktemp)
trap 'rm -f "$pwfile1" "$pwfile2"' EXIT
printf '%s' "$src_pw" > "$pwfile1"; printf '%s' "$dst_pw" > "$pwfile2"

docker run --rm -v "$pwfile1:/p1:ro" -v "$pwfile2:/p2:ro" gilleslamiral/imapsync:2.326@sha256:ece980cb0fd2806369975d2989a3e8d9fbf28d632cdd45a05961a1e511612ed5 imapsync \
  --host1 "$src_host" --ssl1 --user1 "$user" --passfile1 /p1 \
  --host2 "$dst_host" --ssl2 --user2 "$user" --passfile2 /p2 \
  --automap --syncinternaldates --addheader --nofoldersizes \
  --exclude '^(Spam|Junk|Trash|Notification)$'
