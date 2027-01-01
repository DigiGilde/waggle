#!/usr/bin/env bash
# Prepare a release as one commit, "Release <tag>", on a new branch
# release/<tag>:
# - the changelog fragments in changelog.d/ become the '## [<tag>]' section of
#   CHANGELOG.md, above the newest version, with a reference link at the bottom,
#   and the [unreleased] comparison moves on to compare from <tag>;
# - the in-app notes (changelog.d/*.note.md) are joined into
#   frontend/src/content/releases/<version>.md;
# - all fragments are deleted;
# - changelog.d/.release-base records the beta commit this was prepared from, so
#   that a PR merged before the release PR stops the release (release-base.sh).
# It pushes the branch and opens the release PR with gh. Its merge is the
# release: release-tag.yaml tags it (release-tag.sh does the same by hand).
#
# When such a PR stopped a merged release and left no fragments, this prepares
# the same tag again from the current beta and lists what was merged in the PR.
#
# $1 is the tag; without it next-calver-tag.sh picks today's. Run from the
# repository root, on a clean beta that matches the release remote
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
[[ "$(git rev-parse --abbrev-ref HEAD)" == beta ]] || die "a release is prepared from beta"
remote="$(bash "$scripts/release-remote.sh")"
git fetch --quiet "$remote" beta --tags
[[ "$(git rev-parse HEAD)" == "$(git rev-parse "$remote/beta")" ]] \
  || die "beta here is not $remote/beta; pull first"
command -v gh >/dev/null || die "gh is not installed; it opens the release PR (brew install gh)"

all="$(find "$fragments" -type f -name '*.md' ! -name README.md 2>/dev/null | sort || true)"
changes="$(command grep -v '\.note\.md$' <<<"$all" || true)"
notes="$(command grep '\.note\.md$' <<<"$all" || true)"

# A release that was merged but refused by release-decide.sh.
stopped=""
if [[ -z "$all" ]]; then
  if decision="$(bash "$scripts/release-decide.sh" 2>/dev/null)"; then
    [[ "$decision" != "tag "* ]] || die "beta already carries a release that only needs its tag: just release-tag"
  else
    stopped="$(awk '/^## \[v/ { sub(/^## \[/, ""); sub(/\].*$/, ""); print; exit }' "$changelog")"
    [[ -z "${1:-}" || "$1" == "$stopped" ]] \
      || die "$stopped is merged but not released, and there are no fragments for $1; prepare $stopped again"
  fi
fi

# Push the branch and open the release PR with body $1.
publish() {
  git push --quiet -u "$remote" "release/$tag" \
    || die "pushing release/$tag to $remote failed; push it and open the PR by hand"
  gh pr create --base beta --head "release/$tag" \
    --title "Release $tag" --body "$1" \
    || die "release/$tag is pushed, but opening the PR failed; open it by hand (base beta)"
  echo "Merging the PR releases: the release-tag workflow tags it and production follows."
}

tag="${stopped:-${1:-$(bash "$scripts/next-calver-tag.sh")}}"
bash "$scripts/validate-calver-tag.sh" "$tag"
if git rev-parse -q --verify "refs/tags/$tag" >/dev/null; then
  die "$tag is already tagged"
fi
if [[ -z "$stopped" ]] && command grep -qxF "## [$tag]" "$changelog"; then
  die "$changelog already has '## [$tag]'"
fi
if git rev-parse -q --verify "refs/heads/release/$tag" >/dev/null; then
  die "branch release/$tag already exists, from an earlier attempt; delete it (git branch -D release/$tag) or give another tag"
fi
command grep -q '^## \[v' "$changelog" || die "$changelog has no '## [v...]' heading to put the new section above"

if [[ -n "$stopped" ]]; then
  base_file="$fragments/.release-base"
  since="$(cat "$base_file" 2>/dev/null || true)"
  if [[ -z "$since" ]] || ! git merge-base --is-ancestor "$since" HEAD 2>/dev/null; then
    since="$(bash "$scripts/newest-calver-tag.sh")"
  fi
  merged="$(git log --first-parent --format='- %s' "$since..HEAD")"
  git switch --quiet --create "release/$tag"
  git rev-parse HEAD > "$base_file"
  git add "$base_file"
  git commit --quiet -m "Release $tag"
  echo "Prepared $tag again on branch release/$tag. Merged since it was first prepared:"
  echo "$merged"
  publish "Prepares $tag again: it was merged but not released, because other changes were merged in between. Its changelog section does not mention those, so add what is missing here. Merging this releases everything on \`beta\`, including:"$'\n\n'"$merged"
  exit 0
fi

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

base="$(git rev-parse HEAD)"
git switch --quiet --create "release/$tag"

# The section goes above the newest version, the link on top of the block:
# both list the newest version first.
tmp="$(mktemp)"
SECTION="$section" awk '
  !done && /^## \[v/ { print ENVIRON["SECTION"]; print ""; done = 1 }
  { print }
' "$changelog" | awk -v tag="$tag" -v url="$repo_url" '
  /^\[unreleased\]: / { print "[unreleased]: " url "/compare/" tag "...beta"; next }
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
echo "$base" > "$fragments/.release-base"
git add "$fragments/.release-base"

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
body="$body, built from the fragments in \`changelog.d/\`. Merging this releases: the release-tag workflow tags it and production follows. A PR merged into \`beta\` before this one stops the release."
if command grep -q '\.rollout\.md$' <<<"$changes"; then
  body="$body"$'\n\n'"This release has a Note when rolling out: do the work it describes before merging."
fi
publish "$body"
