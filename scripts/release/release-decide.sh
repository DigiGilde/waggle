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
# newest commit whose newest section is still <tag>, that carries no fragments
# and that landed on the beta commit the release was prepared from
# (release-base.sh). A merge after the release PR did not, so it is skipped and
# waits for the next release; that also lets a tag that failed earlier be set on
# a later push. Fails when no commit qualifies (something was merged between
# preparing and merging the release), or on a malformed heading.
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

# The fragments committed in $1.
fragments_in() {
  git ls-tree -r --name-only "$1" -- changelog.d \
    | command grep -vE '^changelog\.d/(README\.md|\.release-base)$' || true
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

released=""
while IFS= read -r commit; do
  [[ "$(newest_in "$commit")" == "$top" ]] || break
  released="$commit"
  if [[ -z "$(fragments_in "$commit")" ]] && bash "$scripts/release-base.sh" "$commit" 2>/dev/null; then
    echo "tag $top $commit"
    exit 0
  fi
done < <(git rev-list --first-parent HEAD)

# The oldest commit with the section is the merged release PR: say what is wrong
# with that one.
left="$(fragments_in "$released")"
if [[ -n "$left" ]]; then
  echo "error: fragments still in changelog.d/ at ${released:0:12}, so not in the CHANGELOG section:" >&2
  printf '%s\n' "$left" | sed 's/^/  /' >&2
fi
bash "$scripts/release-base.sh" "$released" || true
die "'## [$top]' is not tagged: changes that are not in it would reach production unmentioned. Prepare the release again (just release-prepare)"
