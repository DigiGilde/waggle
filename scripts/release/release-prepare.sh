#!/usr/bin/env bash
# Prepare a release as one commit, "Release <tag>", on a new branch
# release/<tag>:
# - the changelog fragments in changelog.d/ become the '## [<tag>]' section of
#   CHANGELOG.md, above the newest version, with a reference link at the bottom,
#   and the [unreleased] comparison moves on to compare from <tag>;
# - the in-app notes (changelog.d/*.note.md) are joined into
#   frontend/src/content/releases/<version>.md;
# - all fragments are deleted.
# It pushes the branch and opens the release PR with tea. Its merge is the
# release: release-tag.yaml tags it (release-tag.sh does the same by hand).
#
# $1 is the tag; without it next-calver-tag.sh picks today's. Run from the
# repository root, on a clean main that matches the release remote
# (release-remote.sh: origin, or RELEASE_REMOTE).
set -euo pipefail

scripts="$(cd "$(dirname "$0")" && pwd)"
changelog=CHANGELOG.md
fragments=changelog.d

die() {
  echo "error: $*" >&2
  exit 1
}

[[ -z "$(git status --porcelain)" ]] || die "there are uncommitted changes"
[[ "$(git rev-parse --abbrev-ref HEAD)" == main ]] || die "a release is prepared from main"
remote="$(bash "$scripts/release-remote.sh")"
git fetch --quiet "$remote" main --tags
[[ "$(git rev-parse HEAD)" == "$(git rev-parse "$remote/main")" ]] \
  || die "main here is not $remote/main; pull first"
command -v tea >/dev/null || die "tea is not installed; it opens the release PR (brew install tea)"

tag="${1:-$(bash "$scripts/next-calver-tag.sh")}"
bash "$scripts/validate-calver-tag.sh" "$tag"
if git rev-parse -q --verify "refs/tags/$tag" >/dev/null; then
  die "$tag is already tagged"
fi
if command grep -qxF "## [$tag]" "$changelog"; then
  die "$changelog already has '## [$tag]'"
fi
if git rev-parse -q --verify "refs/heads/release/$tag" >/dev/null; then
  die "branch release/$tag already exists, from an earlier attempt; delete it (git branch -D release/$tag) or give another tag"
fi
command grep -q '^## \[v' "$changelog" || die "$changelog has no '## [v...]' heading to put the new section above"

all="$(find "$fragments" -type f -name '*.md' ! -name README.md 2>/dev/null | sort || true)"
changes="$(command grep -v '\.note\.md$' <<<"$all" || true)"
notes="$(command grep '\.note\.md$' <<<"$all" || true)"
[[ -n "$changes" ]] || die "no changelog fragments in $fragments/: nothing to release"
version_notes="frontend/src/content/releases/${tag#v}.md"
if [[ -n "$notes" && -e "$version_notes" ]]; then
  die "$version_notes already exists"
fi

repo_url="$(awk '/^\[v[^]]*\]: .*\/releases\/tag\// { sub(/^\[v[^]]*\]: /, ""); sub(/\/releases\/tag\/.*$/, ""); print; exit }' "$changelog")"
[[ -n "$repo_url" ]] || die "no '[<tag>]: <repo>/releases/tag/<tag>' link in $changelog to copy"

section="$(FRAGMENTS_DIR="$fragments" bash "$scripts/changelog-render.sh" "$tag")"
note_text=""
[[ -z "$notes" ]] || note_text="$(FRAGMENTS_DIR="$fragments" bash "$scripts/changelog-render.sh" --notes)"

git switch --quiet --create "release/$tag"

# The section goes above the newest version, the link on top of the block:
# both list the newest version first.
tmp="$(mktemp)"
SECTION="$section" awk '
  !done && /^## \[v/ { print ENVIRON["SECTION"]; print ""; done = 1 }
  { print }
' "$changelog" | awk -v tag="$tag" -v url="$repo_url" '
  /^\[unreleased\]: / { print "[unreleased]: " url "/compare/" tag "...main"; next }
  !done && /^\[v[^]]*\]: / { print "[" tag "]: " url "/releases/tag/" tag; done = 1 }
  { print }
' > "$tmp"
cat "$tmp" > "$changelog"
rm -f "$tmp"
git add "$changelog"

if [[ -n "$notes" ]]; then
  printf '%s\n' "$note_text" > "$version_notes"
  git add "$version_notes"
fi
while IFS= read -r f; do git rm --quiet "$f"; done <<<"$all"

git commit --quiet -m "Release $tag"

echo "Prepared $tag on branch release/$tag:"
echo "$all" | sed 's/^/  /'
# Not every addition deserves a word in the app, but each one is worth a look.
silent="$(sed -nE 's#^.*/([^/]*)\.added\.md$#\1#p' <<<"$changes" | while IFS= read -r b; do
  command grep -qxF "$fragments/$b.note.md" <<<"$notes" || echo "$b"
done)"
if [[ -n "$silent" ]]; then
  echo "Added without an in-app note (fine if users need not hear about it):"
  echo "$silent" | sed 's/^/  /'
fi
if command grep -q '\.rollout\.md$' <<<"$changes"; then
  echo "This release has a Note when rolling out: do the work it describes before merging the release PR."
fi

body="Changelog section for $tag"
[[ -z "$notes" ]] || body="Changelog section and in-app note for $tag"
body="$body, built from the fragments in \`changelog.d/\`. Merging this releases: the release-tag workflow tags it and production follows."
if command grep -q '\.rollout\.md$' <<<"$changes"; then
  body="$body"$'\n\n'"This release has a Note when rolling out: do the work it describes before merging."
fi
git push --quiet -u "$remote" "release/$tag" \
  || die "pushing release/$tag to $remote failed; push it and open the PR by hand"
tea pr create --remote "$remote" --base main --head "release/$tag" \
  --title "Release $tag" --description "$body" \
  || die "release/$tag is pushed, but opening the PR failed; open it by hand (base main)"
echo "Merging the PR releases: the release-tag workflow tags it and production follows."
