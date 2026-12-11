#!/bin/sh
# Runs once, on the first start of an empty data volume.
# One Postgres instance, two isolated databases: Stalwart's mail store and the TBI app.
set -eu

psql -v ON_ERROR_STOP=1 --username postgres <<SQL
CREATE ROLE stalwart LOGIN PASSWORD '${STALWART_DB_PASSWORD}';
CREATE DATABASE stalwart OWNER stalwart;
CREATE ROLE tbi LOGIN PASSWORD '${APP_DB_PASSWORD}';
CREATE DATABASE tbi OWNER tbi;
REVOKE ALL ON DATABASE stalwart FROM PUBLIC;
REVOKE ALL ON DATABASE tbi FROM PUBLIC;
SQL
