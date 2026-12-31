#!/usr/bin/env bash
# Give the synthetic dev user a connected account, for a spec that needs the
# real backend to accept an account id. Straight into the database: connecting
# one through the API verifies its token against a public HTTPS server. The
# account cannot reach any Mattermost, and is never due for a sync.

set -euo pipefail

DB_NAME="${1:-}"
ACCOUNT_ID="${2:-}"
case "$DB_NAME" in
  waggle_e2e_*) ;;
  *) echo "refusing to write to '$DB_NAME': not an e2e database" >&2; exit 2 ;;
esac

# shellcheck source=./psql-client.sh
. "$(dirname "${BASH_SOURCE[0]}")/psql-client.sh"

"${PSQL[@]}" -d "$DB_NAME" -c "
  INSERT INTO connected_accounts
    (id, user_id, provider, base_url, token_encrypted, meta, status, next_sync_at, created_at, updated_at)
  SELECT '$ACCOUNT_ID', id, 'mattermost', 'https://mm.invalid', '', '{}', 'ok', '2100-01-01', now(), now()
  FROM users WHERE email = 'dev@waggle.local';"
