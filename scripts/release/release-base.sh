#!/usr/bin/env bash
# Did release commit $1 land on the beta commit its release was prepared from?
# release-prepare.sh records that commit in changelog.d/.release-base. When the
# release commit's first parent is another one, something was merged in between:
# it is not in the CHANGELOG section and would reach production unmentioned.
# Fails then, naming what was merged, and also when nothing is recorded.
#
# The first parent is beta for a squash and a merge commit alike, and also for
# the merge commit GitHub builds to test a pull request.
set -euo pipefail

commit="${1:?usage: release-base.sh <commit>}"
file=changelog.d/.release-base

base="$(git show "$commit:$file" 2>/dev/null || true)"
if [[ ! "$base" =~ ^[0-9a-f]{40}$ ]]; then
  echo "error: $file in $commit does not name the beta commit the release was prepared from; release-prepare.sh writes it" >&2
  exit 1
fi
parent="$(git rev-parse --verify "$commit^1")"
[[ "$parent" != "$base" ]] || exit 0

echo "error: this release was prepared from beta at ${base:0:12}, but lands on ${parent:0:12}. Merged in between, and not in its CHANGELOG section:" >&2
if git merge-base --is-ancestor "$base" "$parent" 2>/dev/null; then
  git log --first-parent --format='  %h %s' "$base..$parent" >&2
else
  echo "  unknown: ${base:0:12} is not in the history of ${parent:0:12}" >&2
fi
exit 1
