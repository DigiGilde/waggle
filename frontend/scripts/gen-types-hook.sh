#!/usr/bin/env bash
# Regenerate the API types and fail if that changed anything, the way
# ruff-format does: the file is fixed, and you look at the diff before it goes
# in. This does not replace the CI gate, which is the one that cannot be
# skipped with --no-verify.
set -euo pipefail

root="$(git rev-parse --show-toplevel)"
generated="frontend/src/types/api.generated.ts"

if [ ! -d "$root/frontend/node_modules" ]; then
  echo "gen-types: frontend/node_modules is missing, so the types cannot be regenerated." >&2
  echo "Run 'cd frontend && npm ci', or commit with --no-verify and let CI check it." >&2
  exit 1
fi

before="$(git -C "$root" hash-object "$generated")"
(cd "$root/frontend" && npm run --silent gen:types >/dev/null)
after="$(git -C "$root" hash-object "$generated")"

if [ "$before" != "$after" ]; then
  echo "gen-types: $generated was out of date and has been regenerated." >&2
  echo "Review the diff and stage it:" >&2
  git -C "$root" --no-pager diff -- "$generated" >&2
  exit 1
fi
