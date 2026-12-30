#!/usr/bin/env bash
# Print the git remote a release goes through: RELEASE_REMOTE, default origin.
# Fails unless that remote points at the repository CHANGELOG.md links to, so a
# checkout whose origin is a mirror does not fetch the wrong beta or push a tag
# where nothing deploys. https, ssh:// and scp-style URLs all compare equal.
# Run from the repository root.
set -euo pipefail

remote="${RELEASE_REMOTE:-origin}"

# host/owner/repo of a URL, lowercased, without user, port or .git.
normalize() {
  local u="$1"
  u="${u#*://}"
  u="${u#*@}"
  u="${u%.git}"
  u="${u%/}"
  # scp style: host:owner/repo
  [[ "$u" =~ ^[^/]+:[^0-9/] ]] && u="${u/://}"
  # an explicit port: host:2222/owner/repo
  u="$(sed -E 's#^([^/:]+):[0-9]+/#\1/#' <<<"$u")"
  tr '[:upper:]' '[:lower:]' <<<"$u"
}

expected="$(awk '/^\[v[^]]*\]: .*\/releases\/tag\// { sub(/^\[v[^]]*\]: /, ""); sub(/\/releases\/tag\/.*$/, ""); print; exit }' CHANGELOG.md)"
[[ -n "$expected" ]] || { echo "error: no '[<tag>]: <repo>/releases/tag/<tag>' link in CHANGELOG.md to find the repository from" >&2; exit 1; }
# The configured URL, not `git remote get-url`, which expands insteadOf.
actual="$(git config --get "remote.$remote.url" || true)"
[[ -n "$actual" ]] || { echo "error: there is no git remote '$remote'; set RELEASE_REMOTE to the one for $expected" >&2; exit 1; }

if [[ "$(normalize "$actual")" != "$(normalize "$expected")" ]]; then
  echo "error: remote '$remote' is $actual, not $expected; set RELEASE_REMOTE to the remote for $expected" >&2
  exit 1
fi
echo "$remote"
