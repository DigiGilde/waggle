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
if [ ! -d "$REPO_ROOT/frontend/dist" ] || [ -z "${SKIP_FRONTEND_BUILD:-}" ]; then
  (cd "$REPO_ROOT/frontend" && VITE_DEV_LOGIN=1 npm run build >/dev/null 2>&1)
fi

TEST_DB=/tmp/waggle-playwright-$$.db
rm -f "$TEST_DB"*

# Prefer uv from PATH, fall back to home-local install used by the mybee runner.
UV_BIN="$(command -v uv || true)"
if [ -z "$UV_BIN" ] && [ -x "/home/claude/.local/bin/uv" ]; then
  UV_BIN="/home/claude/.local/bin/uv"
fi
if [ -z "$UV_BIN" ]; then
  echo "uv not found on PATH" >&2
  exit 1
fi

export WAGGLE_SECRET_KEY=$("$UV_BIN" run python -c "import base64, secrets; print(base64.urlsafe_b64encode(secrets.token_bytes(32)).decode().rstrip('='))")
export WAGGLE_ENVIRONMENT=development
export WAGGLE_DATABASE_URL="sqlite+aiosqlite:///$TEST_DB"
export WAGGLE_STATIC_DIR="$REPO_ROOT/frontend/dist"
export WAGGLE_ALLOWED_ORIGINS="http://127.0.0.1:$PORT,http://localhost:$PORT"
# Enable dev-only synthetic-auth fallback so e2e tests can mint a session
# without needing a running Keycloak instance.
export WAGGLE_DEV_SYNTHETIC_AUTH=1

# Cleanup db on exit.
trap 'rm -f "$TEST_DB" "$TEST_DB"-*' EXIT

exec "$UV_BIN" run uvicorn waggle.main:app \
    --host 127.0.0.1 --port "$PORT" --no-access-log
