#!/usr/bin/env bash
# Every PR: what a change says about itself has to reach the next release.
# - Every fragment in changelog.d/ has a known name and kind, and text; a
#   mistake fails here rather than at release time.
# - Nothing is written straight into CHANGELOG.md above the newest version:
#   that text would never reach a release section.
# - The [unreleased] comparison starts at the newest version.
# - A new, untagged version section comes only from a release/<tag> branch.
# - That release PR was prepared from beta as it is now (release-base.sh).
# - No unreleased.md from before changelog.d: the release no longer reads it.
# Run from the repository root.
set -euo pipefail

changelog=CHANGELOG.md
fail=0

if ! bash "$(dirname "$0")/changelog-render.sh" --check; then
  echo "error: see changelog.d/README.md for how a fragment is named" >&2
  fail=1
fi

# Above the newest version is only the file's introduction: an entry or a
# heading there is a change written by hand that no release would pick up.
stray="$(awk '/^## \[v/ { exit } /^(- |### )/ { print }' "$changelog")"
if [[ -n "$stray" ]]; then
  printf '%s\n' "$stray" | sed 's/^/  /' >&2
  echo "error: an entry above the newest version in $changelog; put it in a fragment in changelog.d/ instead" >&2
  fail=1
fi

newest="$(awk '/^## \[v/ { sub(/^## \[/, ""); sub(/\].*$/, ""); print; exit }' "$changelog")"
if ! command grep -qE "^\[unreleased\]: .*/compare/${newest//./\\.}\.\.\.beta$" "$changelog"; then
  echo "error: $changelog needs '[unreleased]: <repo>/compare/$newest...beta', comparing beta with the newest version" >&2
  fail=1
fi

# Merging an untagged version section releases it (release-decide.sh), so only
# the PR release-prepare.sh opened may bring one. HEAD_REF is the PR's branch;
# outside a PR there is nothing to check.
if [[ -n "$newest" && "${HEAD_REF:-}" == "release/$newest" ]] \
  && ! git rev-parse -q --verify "refs/tags/$newest" >/dev/null \
  && ! bash "$(dirname "$0")/release-base.sh" HEAD; then
  echo "error: merge beta into $HEAD_REF, move any new fragment into the section, and record it: git rev-parse origin/beta > changelog.d/.release-base (docs/deployment.md#releasing)" >&2
  fail=1
fi
if [[ -n "${HEAD_REF:-}" && -n "$newest" ]] \
  && ! git rev-parse -q --verify "refs/tags/$newest" >/dev/null \
  && [[ "$HEAD_REF" != "release/$newest" ]]; then
  newest_tag="$(bash "$(dirname "$0")/newest-calver-tag.sh")"
  if [[ -z "$newest_tag" || "$(printf '%s\n%s\n' "$newest" "$newest_tag" | sort -V | tail -n1)" == "$newest" ]]; then
    echo "error: '## [$newest]' has no tag yet, and merging it would release it; only the release PR from release/$newest may add it (just release-prepare). If it is already on beta, its tag is missing: run 'just release-tag'." >&2
    fail=1
  fi
fi

if [[ -e frontend/src/content/releases/unreleased.md ]]; then
  echo "error: frontend/src/content/releases/unreleased.md is no longer read; make it changelog.d/<slug>.note.md" >&2
  fail=1
fi

exit "$fail"
