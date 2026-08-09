#!/usr/bin/env bash
# How to reach the throwaway Postgres, for the scripts that create and drop the
# per-worker database. Sourced, not run: it sets PSQL as an array.
#
# Defaults match the dev compose stack (compose.dev.yaml); CI overrides them via
# env (see the "Install + start Postgres" step in .forgejo/workflows/ci.yml).

: "${PGHOST:=localhost}"
: "${PGPORT:=5432}"
: "${PGUSER:=waggle}"
: "${PGPASSWORD:=waggle}"
export PGHOST PGPORT PGUSER PGPASSWORD

# psql on PATH (CI installs postgresql natively) or, locally, the client
# bundled in the dev compose container. No silent third option: fail loudly
# if neither is available.
if command -v psql >/dev/null 2>&1; then
  PSQL=(psql -v ON_ERROR_STOP=1 -q -d postgres)
elif podman exec waggle-postgres-dev true >/dev/null 2>&1; then
  PSQL=(podman exec -e PGHOST=localhost -e PGPORT=5432 -e PGUSER -e PGPASSWORD \
    waggle-postgres-dev psql -v ON_ERROR_STOP=1 -q -d postgres)
else
  echo "no psql client found (checked PATH and the waggle-postgres-dev container)" >&2
  exit 1
fi
