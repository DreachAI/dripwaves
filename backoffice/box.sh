#!/bin/bash
# Runs inside the Daytona box. The last line prints only if every line above it, vitest included, exited zero.
set -euo pipefail
cd /work/repo
B=/usr/lib/postgresql/18/bin
clean() { env -i PATH="$PATH" HOME=/root CI=1 "$@"; }
(apt-get update -qq && apt-get install -y -qq --no-install-recommends libfaketime) >/dev/null
clean pnpm install --frozen-lockfile --prefer-offline --store-dir /opt/pnpm-store --silent
install -d -o postgres /work/pg
su postgres -c "$B/initdb -D /work/pg --encoding=UTF8 --locale=C.UTF-8 --auth=trust --username=postgres" >/dev/null
echo "-30d" >/work/offset # PostgreSQL starts in the past, so the test only ever moves it forward
FAKE="LD_PRELOAD=$(echo /usr/lib/*/faketime/libfaketime.so.1) FAKETIME_TIMESTAMP_FILE=/work/offset FAKETIME_NO_CACHE=1 DONT_FAKE_MONOTONIC=1"
su postgres -c "env $FAKE $B/pg_ctl -D /work/pg -l /work/pg/log -o '-c listen_addresses=127.0.0.1 -c fsync=off -c autovacuum=off -c max_connections=200' -w start" >/dev/null
clean DATABASE_URL=postgres://postgres@127.0.0.1:5432/postgres \
  pnpm exec vitest run --project backoffice --no-color --reporter=verbose backoffice/test/firm.test.ts
echo "KEN_PASS $1"
