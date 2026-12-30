#!/usr/bin/env bash
# Assert every ghcr.io image ref given is pullable WITHOUT credentials, the way
# ZAD pulls it. Exit 0 if all are, 1 otherwise.
#
# Usage: assert-public-image.sh ghcr.io/owner/name:tag [more refs...]
set -euo pipefail

if [[ $# -eq 0 ]]; then
  echo "error: no image refs given" >&2
  exit 1
fi

# Without these Accept headers ghcr.io 404s an image stored as an OCI index.
accept='application/vnd.oci.image.index.v1+json'
accept+=',application/vnd.docker.distribution.manifest.list.v2+json'
accept+=',application/vnd.docker.distribution.manifest.v2+json'
accept+=',application/vnd.oci.image.manifest.v1+json'

fail=0
for ref in "$@"; do
  if [[ "$ref" != ghcr.io/*:* ]]; then
    echo "error: expected a ghcr.io/<owner>/<name>:<tag> ref, got '$ref'" >&2
    exit 1
  fi
  name="${ref#ghcr.io/}"; name="${name%:*}"
  tag="${ref##*:}"

  # Unauthenticated on purpose: an authenticated probe passes against a private
  # package and proves nothing about what ZAD sees.
  token="$(curl -fsSL "https://ghcr.io/token?service=ghcr.io&scope=repository:${name}:pull" \
    | sed -n 's/.*"token":"\([^"]*\)".*/\1/p')"
  code="$(curl -s -o /dev/null -w '%{http_code}' \
    -H "Authorization: Bearer ${token}" \
    -H "Accept: ${accept}" \
    "https://ghcr.io/v2/${name}/manifests/${tag}")"

  if [[ "$code" == "200" ]]; then
    echo "ok   - ${ref} is publicly pullable"
  else
    echo "FAIL - ${ref} is not anonymously pullable (HTTP ${code})" >&2
    fail=1
  fi
done

if (( fail )); then
  echo "Set the package to Public in its settings (repository page, Packages), then re-run." >&2
fi
exit $fail
