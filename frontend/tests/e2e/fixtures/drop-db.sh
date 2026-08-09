#!/usr/bin/env bash
# Drop one throwaway e2e database. Called by the worker fixture after it has
# killed the stack, because start-stack.sh cannot do it itself: it ends in
# `exec uvicorn`, so no shell survives to run a trap, and the fixture kills the
# process group with SIGKILL anyway.
#
# WITH (FORCE) because the backend's connections may outlive the SIGKILL by a
# moment. Never fatal: a leaked database costs disk, a failed teardown would
# cost a red test run.

set -uo pipefail

DB_NAME="${1:-}"
if [ -z "$DB_NAME" ]; then
  echo "usage: drop-db.sh <database>" >&2
  exit 2
fi

# Guard against dropping anything that is not ours - the dev database sits on
# the same server.
case "$DB_NAME" in
  waggle_e2e_*) ;;
  *) echo "refusing to drop '$DB_NAME': not an e2e database" >&2; exit 2 ;;
esac

# shellcheck source=./psql-client.sh
. "$(dirname "${BASH_SOURCE[0]}")/psql-client.sh"

"${PSQL[@]}" -c "DROP DATABASE IF EXISTS $DB_NAME WITH (FORCE);"
