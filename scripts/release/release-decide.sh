#!/usr/bin/env bash
# Decide whether there is a release to tag, from CHANGELOG.md, changelog.d/ and
# the existing git tags. Prints on stdout:
#   tag <tag> <commit>  the newest '## [<tag>]' section on HEAD has no git tag
#                       yet and is newer than every tag: a release PR from
#                       release-prepare.sh was merged, and <commit> is its
#                       release commit
#   none -              nothing to tag
#
# The release commit is found by walking HEAD's first-parent history back: the
# newest commit whose newest section is still <tag> and that carries no
# fragments. A merge after the release PR brings fragments of its own, so it is
# skipped and waits for the next release; that also lets a tag that failed
# earlier be set on a later push. Fails when no commit qualifies (the release
# PR itself carried fragments), or on a malformed heading.
#
# Reads the committed tree, not the working copy. Assumes full history and tags.
set -euo pipefail

scripts="$(dirname "$0")"

die() {
  echo "error: $*" >&2
  exit 1
}

# The newest version heading in CHANGELOG.md as committed in $1. awk reads to
# the end: stopping early would kill `git show` with SIGPIPE on a file larger
# than the pipe buffer, and pipefail would end the script.
newest_in() {
  git show "$1:CHANGELOG.md" 2>/dev/null \
    | awk '!found && /^## \[v/ { sub(/^## \[/, ""); sub(/\].*$/, ""); print; found = 1 }'
}

# The fragments committed in $1, README.md aside.
fragments_in() {
  git ls-tree -r --name-only "$1" -- changelog.d \
    | command grep -v '^changelog\.d/README\.md$' || true
}

git cat-file -e HEAD:CHANGELOG.md 2>/dev/null || die "HEAD has no CHANGELOG.md"
top="$(newest_in HEAD)"
if [[ -z "$top" ]]; then
  echo "none -"
  exit 0
fi
bash "$scripts/validate-calver-tag.sh" "$top"

if git rev-parse -q --verify "refs/tags/$top" >/dev/null; then
  echo "none -"
  exit 0
fi
newest="$(bash "$scripts/newest-calver-tag.sh")"
if [[ -n "$newest" && ( "$top" == "$newest" || "$(printf '%s\n%s\n' "$top" "$newest" | sort -V | tail -n1)" != "$top" ) ]]; then
  echo "none -"
  exit 0
fi

while IFS= read -r commit; do
  [[ "$(newest_in "$commit")" == "$top" ]] || break
  if [[ -z "$(fragments_in "$commit")" ]]; then
    echo "tag $top $commit"
    exit 0
  fi
done < <(git rev-list --first-parent HEAD)

die "'## [$top]' has no tag, but every commit carrying it also carries fragments: changes that are not in its CHANGELOG section and would reach production unmentioned. Prepare the release again (just release-prepare)"
