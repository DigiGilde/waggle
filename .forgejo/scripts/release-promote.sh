#!/usr/bin/env bash
# Promote '## [Unreleased]' in CHANGELOG.md to '## [<tag>]' for release $1:
# a fresh empty Unreleased goes above it, the [Unreleased] compare link moves
# to <tag> and a [<tag>] link is added under it. Then the in-app release notes
# (unreleased.md) are named after the version when they have content, and
# removed when the file is empty. Changes are staged with git, not committed.
#
# Reads CHANGELOG_FILE (default CHANGELOG.md) and RELEASE_NOTES_FILE (default
# frontend/src/content/releases/unreleased.md). Run from the repository root.
set -euo pipefail

tag="${1:-}"
bash "$(dirname "$0")/validate-calver-tag.sh" "$tag"

changelog="${CHANGELOG_FILE:-CHANGELOG.md}"
notes="${RELEASE_NOTES_FILE:-frontend/src/content/releases/unreleased.md}"

if [[ ! -f "$changelog" ]]; then
  echo "error: $changelog not found" >&2
  exit 1
fi
if ! command grep -qx '## \[Unreleased\]' "$changelog"; then
  echo "error: no '## [Unreleased]' heading in $changelog" >&2
  exit 1
fi
unreleased="$(bash "$(dirname "$0")/changelog-section.sh" Unreleased 2>/dev/null || true)"
if command grep -qF '<!-- release: hold -->' <<<"$unreleased"; then
  echo "error: Unreleased is on hold; remove '<!-- release: hold -->' in a PR to release it" >&2
  exit 1
fi
if command grep -qxF "## [$tag]" "$changelog"; then
  echo "error: $changelog already has a '## [$tag]' section" >&2
  exit 1
fi

repo_url="$(sed -nE 's#^\[Unreleased\]: (.*)/compare/.*$#\1#p' "$changelog")"
if [[ -z "$repo_url" ]]; then
  echo "error: no '[Unreleased]: <repo>/compare/...' link in $changelog" >&2
  exit 1
fi

tmp="$(mktemp)"
awk -v tag="$tag" -v url="$repo_url" '
  $0 == "## [Unreleased]" { print; print ""; print "## [" tag "]"; next }
  /^\[Unreleased\]: / {
    print "[Unreleased]: " url "/compare/" tag "...main"
    print "[" tag "]: " url "/releases/tag/" tag
    next
  }
  { print }
' "$changelog" > "$tmp"
cat "$tmp" > "$changelog"
rm -f "$tmp"
git add "$changelog"

if [[ -f "$notes" ]]; then
  if command grep -q '[^[:space:]]' "$notes"; then
    git mv "$notes" "$(dirname "$notes")/${tag#v}.md"
  else
    git rm -q "$notes"
  fi
fi
