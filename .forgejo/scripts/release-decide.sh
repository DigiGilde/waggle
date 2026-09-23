#!/usr/bin/env bash
# Decide what a push to main does, from CHANGELOG.md and the existing git tags.
# Prints "<route> <tag>" on stdout:
#   release <tag>  Unreleased has entries: promote them to <tag> and tag that
#   tag <tag>      Unreleased is empty or missing, and the topmost version
#                  heading '## [<tag>]' has no git tag of that name yet (a PR
#                  promoted it by hand): tag this commit
#   stage -        Unreleased holds a '<!-- release: hold -->' marker or a
#                  'Note when rolling out' section: staging only, no release
#   none -         nothing to release
#
# RELEASE_IGNORE_HOLD=1 skips both hold checks; tag-release uses it only to
# log what a held push would release.
# RELEASE_DATE (YYYY.M.D) overrides today's date; tests use it.
# Reads CHANGELOG_FILE like changelog-section.sh (default CHANGELOG.md).
# Assumes tags are fetched.
set -euo pipefail

scripts="$(dirname "$0")"
changelog="${CHANGELOG_FILE:-CHANGELOG.md}"
if [[ ! -f "$changelog" ]]; then
  echo "error: $changelog not found" >&2
  exit 1
fi
HOLD='<!-- release: hold -->'

# changelog-section.sh fails on a missing or empty section; both mean "nothing
# unreleased" here.
unreleased="$(bash "$scripts/changelog-section.sh" Unreleased 2>/dev/null || true)"

if [[ "${RELEASE_IGNORE_HOLD:-}" != 1 ]]; then
  if command grep -qF "$HOLD" <<<"$unreleased" \
    || command grep -qx '### Note when rolling out' <<<"$unreleased"; then
    echo "stage -"
    exit 0
  fi
fi

newest="$(bash "$scripts/newest-calver-tag.sh")"

tagged() { git rev-parse -q --verify "refs/tags/$1" >/dev/null; }

# True when $1 sorts strictly after $2 (or $2 is empty); production is forward-only.
newer_than() {
  [[ -z "$2" ]] && return 0
  [[ "$1" != "$2" && "$(printf '%s\n%s\n' "$1" "$2" | sort -V | tail -n1)" == "$1" ]]
}

content="$(command grep -vF "$HOLD" <<<"$unreleased" | command grep '[^[:space:]]' || true)"
if [[ -n "$content" ]]; then
  base="v${RELEASE_DATE:-$(TZ=Europe/Amsterdam date +%Y.%-m.%-d)}"
  tag="$base"
  n=1
  while tagged "$tag"; do
    tag="$base.$n"
    n=$((n + 1))
  done
  if ! newer_than "$tag" "$newest"; then
    echo "error: next tag '$tag' is not newer than '$newest'; is the date right?" >&2
    exit 1
  fi
  echo "release $tag"
  exit 0
fi

top="$(sed -nE 's/^## \[(v[^]]*)\].*$/\1/p' "$changelog" | head -n1)"
if [[ -n "$top" ]]; then
  bash "$scripts/validate-calver-tag.sh" "$top"
  if ! tagged "$top" && newer_than "$top" "$newest"; then
    echo "tag $top"
    exit 0
  fi
fi

echo "none -"
