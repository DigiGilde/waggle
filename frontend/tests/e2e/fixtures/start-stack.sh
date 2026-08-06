#!/usr/bin/env bash
# Start backend (met gebundelde frontend) voor Playwright tests.
# - Dev-mode: Secure cookie = false (werkt over HTTP)
# - WAGGLE_DEV_SYNTHETIC_AUTH=1: e2e mint sessies via POST /api/auth/login zonder password

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../.." && pwd)"
cd "$REPO_ROOT/backend"

# Port: from playwright.config.ts via env-var. Default keeps script callable
# stand-alone (e.g. for local debugging without playwright).
PORT="${WAGGLE_E2E_PORT:-18190}"

# Bouw frontend naar dist/ (zodat backend 'm kan serven). Onder `set -u`
# moet SKIP_FRONTEND_BUILD via :- defaulten anders crasht het script
# wanneer de var niet is gezet (zoals op CI).
# VITE_DEV_LOGIN=1: de e2e-suite test de dev-login-knop, die alleen in
# opt-in builds bestaat (prod-build shaket 'm eruit). Zonder dit faalt
# dev-login.spec.ts.
# build:app = vite zonder vue-tsc: serven vraagt geen typecheck, en op CI
# doet frontend-test die al.
if [ ! -d "$REPO_ROOT/frontend/dist" ] || [ -z "${SKIP_FRONTEND_BUILD:-}" ]; then
  (cd "$REPO_ROOT/frontend" && VITE_DEV_LOGIN=1 npm run build:app >/dev/null 2>&1)
fi

# Prefer uv from PATH, fall back to home-local install used by the CI runner.
UV_BIN="$(command -v uv || true)"
if [ -z "$UV_BIN" ] && [ -x "/home/claude/.local/bin/uv" ]; then
  UV_BIN="/home/claude/.local/bin/uv"
fi
if [ -z "$UV_BIN" ]; then
  echo "uv not found on PATH" >&2
  exit 1
fi

# Connection details for a throwaway Postgres database. Defaults match the
# dev compose stack (compose.dev.yaml); CI overrides these via env (see the
# "Install + start Postgres" step in .forgejo/workflows/ci.yml).
: "${PGHOST:=localhost}"
: "${PGPORT:=5432}"
: "${PGUSER:=waggle}"
: "${PGPASSWORD:=waggle}"
export PGHOST PGPORT PGUSER PGPASSWORD
# Per-process name: two worktrees running Playwright against the same Postgres
# must not have the second run's DROP DATABASE kill the first run's backend.
DB_NAME="waggle_e2e_$$"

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

# Dedicated database, not a schema: a schema would need CREATE SCHEMA to run
# before Alembic, adding a step and an ordering constraint.
#
# Playwright's webServer teardown has no gracefulShutdown configured, so it
# SIGKILLs this script's whole process group on every stop (pass or fail) -
# no shell, trap or signal handler downstream of that can run. There is
# therefore no teardown step here; a leaked database is cleaned up by the run
# that reuses this PID. WITH (FORCE) matters for exactly that case: a lingering
# connection from a previous SIGKILLed run must not make this DROP fail,
# because under `set -euo pipefail` that would abort the script before the
# server ever starts.
"${PSQL[@]}" -c "DROP DATABASE IF EXISTS $DB_NAME WITH (FORCE);"
"${PSQL[@]}" -c "CREATE DATABASE $DB_NAME OWNER $PGUSER;"

export WAGGLE_SECRET_KEY=$("$UV_BIN" run python -c "import base64, secrets; print(base64.urlsafe_b64encode(secrets.token_bytes(32)).decode().rstrip('='))")
export WAGGLE_ENVIRONMENT=development
export WAGGLE_DATABASE_URL="postgresql+asyncpg://$PGUSER:$PGPASSWORD@$PGHOST:$PGPORT/$DB_NAME"
export WAGGLE_STATIC_DIR="$REPO_ROOT/frontend/dist"
export WAGGLE_ALLOWED_ORIGINS="http://127.0.0.1:$PORT,http://localhost:$PORT"
# Enable dev-only synthetic-auth fallback so e2e tests can mint a session
# without needing a running Keycloak instance.
export WAGGLE_DEV_SYNTHETIC_AUTH=1

exec "$UV_BIN" run uvicorn waggle.main:app \
    --host 127.0.0.1 --port "$PORT" --no-access-log
