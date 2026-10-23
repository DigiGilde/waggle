#!/usr/bin/env bash
# Print the tag the next release gets: v<today> (Europe/Amsterdam), or
# v<today>.<n> when that tag exists or CHANGELOG.md already has its section (a
# release prepared but not yet tagged). Fails when the result is not newer than
# the newest tag: production is forward-only.
#
# RELEASE_DATE (YYYY.M.D) overrides today; tests use it. Reads CHANGELOG_FILE
# (default CHANGELOG.md). Assumes tags are fetched.
set -euo pipefail

changelog="${CHANGELOG_FILE:-CHANGELOG.md}"

taken() {
  git rev-parse -q --verify "refs/tags/$1" >/dev/null && return 0
  [[ -f "$changelog" ]] && command grep -qxF "## [$1]" "$changelog"
}

base="v${RELEASE_DATE:-$(TZ=Europe/Amsterdam date +%Y.%-m.%-d)}"
tag="$base"
n=1
while taken "$tag"; do
  tag="$base.$n"
  n=$((n + 1))
done

newest="$(bash "$(dirname "$0")/newest-calver-tag.sh")"
if [[ -n "$newest" && ( "$tag" == "$newest" || "$(printf '%s\n%s\n' "$tag" "$newest" | sort -V | tail -n1)" != "$tag" ) ]]; then
  echo "error: next tag '$tag' is not newer than '$newest'; is the date right?" >&2
  exit 1
fi

echo "$tag"
