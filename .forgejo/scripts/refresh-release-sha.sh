#!/usr/bin/env bash
# Refresh the companion *_SHA256 pin after Renovate bumps a *_VERSION.
#
# The github-releases customManager (renovate.json) updates the version in the
# workflow YAML but never the hardcoded sha256 the install step verifies against,
# so every uv/trivy bump would otherwise break CI closed until a maintainer
# refreshed the pin by hand. Renovate runs this as a postUpgradeTask and commits
# the changed file into the same PR.
#
# Usage: refresh-release-sha.sh <depName> <newVersion>
# Best-effort: on a fetch/parse failure it logs and exits 0 (leaving the stale
# pin - no worse than before) so it can never abort Renovate's PR.
set -uo pipefail
cd "$(dirname "$0")/../.." || exit 0

dep="${1:-}"
ver="${2:-}"
if [[ -z "$dep" || -z "$ver" ]]; then
  echo "refresh-release-sha: usage: $0 <depName> <newVersion>" >&2
  exit 0
fi

fetch() { curl -fsSL "$1" 2>/dev/null || wget -qO- "$1" 2>/dev/null; }

case "$dep" in
  astral-sh/uv)
    file=".forgejo/workflows/ci.yml"; var="UV_SHA256"
    art="uv-x86_64-unknown-linux-gnu.tar.gz"
    sha="$(fetch "https://github.com/astral-sh/uv/releases/download/${ver}/${art}.sha256" | awk 'NR==1{print $1}')"
    ;;
  aquasecurity/trivy)
    file=".forgejo/workflows/security-scan.yaml"; var="TRIVY_BIN_SHA256"
    art="trivy_${ver}_Linux-64bit.tar.gz"
    sha="$(fetch "https://github.com/aquasecurity/trivy/releases/download/v${ver}/trivy_${ver}_checksums.txt" | awk -v a="$art" '$2==a{print $1}')"
    ;;
  *)
    echo "refresh-release-sha: no sha pin known for '$dep', nothing to do" >&2
    exit 0
    ;;
esac

if [[ ! "$sha" =~ ^[0-9a-f]{64}$ ]]; then
  echo "refresh-release-sha: no valid sha256 for $dep $ver (got '${sha:-}'), leaving pin unchanged" >&2
  exit 0
fi

tmp="$(mktemp)"
if sed -E "s|^([[:space:]]*${var}: )[0-9a-f]{64}.*|\1${sha}|" "$file" >"$tmp" && ! cmp -s "$file" "$tmp"; then
  mv "$tmp" "$file"
  echo "refresh-release-sha: ${var} -> ${sha} in ${file}" >&2
else
  rm -f "$tmp"
  echo "refresh-release-sha: ${var} in ${file} already current (or not found)" >&2
fi
