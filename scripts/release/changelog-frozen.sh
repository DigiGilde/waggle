#!/usr/bin/env bash
# Guard against CHANGELOG.md drifting from a release already tagged. The
# Forgejo release is generated from a tag's section at tag time; an edit to
# that section afterwards leaves the published notes and the file disagreeing
# with no warning anywhere (found when cutting v2026.8.11: two commits landed
# under an already-tagged heading instead of Unreleased).
#
# For every '## [<tag>]' heading in CHANGELOG.md whose tag exists in git, the
# section text must be byte-identical to the same section in
# `git show <tag>:CHANGELOG.md`. '## [Unreleased]' is always exempt. No
# positional args; reads CHANGELOG_FILE like changelog-section.sh (default
# CHANGELOG.md).
#
# Every tag older than commit 111f2f6 ("Documentation in English, interface
# stays Dutch") fails this check, not from drift but because that commit
# translated the whole file, already-tagged sections included, before this gate
# existed. So the exemption is "tagged before the translation", which the
# script derives itself: a tag reachable from CHANGELOG_FROZEN_BASELINE is
# skipped. Nothing tagged after it can ever be exempt, and there is no list to
# grow. An empty baseline, or one this checkout does not have, exempts nothing.
set -euo pipefail

changelog="${CHANGELOG_FILE:-CHANGELOG.md}"
if [[ ! -f "$changelog" ]]; then
  echo "error: $changelog not found" >&2
  exit 1
fi

baseline="${CHANGELOG_FROZEN_BASELINE-111f2f6d}"
if [[ -n "$baseline" ]] && ! git rev-parse -q --verify "${baseline}^{commit}" >/dev/null; then
  baseline=""
fi

script_dir="$(dirname "$0")"
section_sh="$script_dir/changelog-section.sh"

fail=0
tags_found=0
while IFS= read -r tag; do
  if ! git rev-parse -q --verify "refs/tags/$tag" >/dev/null; then
    continue
  fi
  tags_found=$((tags_found + 1))
  if [[ -n "$baseline" ]] && git merge-base --is-ancestor "$tag" "$baseline"; then
    continue
  fi

  current="$(CHANGELOG_FILE="$changelog" bash "$section_sh" "$tag" 2>/dev/null || true)"

  tagged_file="$(mktemp)"
  git show "$tag:CHANGELOG.md" > "$tagged_file" 2>/dev/null || true
  tagged="$(CHANGELOG_FILE="$tagged_file" bash "$section_sh" "$tag" 2>/dev/null || true)"
  rm -f "$tagged_file"

  if [[ "$current" != "$tagged" ]]; then
    echo "error: '## [$tag]' has changed since it was tagged" >&2
    diff <(printf '%s\n' "$tagged") <(printf '%s\n' "$current") >&2 || true
    fail=1
  fi
done < <(command grep -oE '^## \[v[0-9]{4}\.[0-9]{1,2}\.[0-9]{1,2}(\.[0-9]+)?\]' "$changelog" | sed -E 's/^## \[(.*)\]$/\1/')

# A run that checked nothing is indistinguishable from a broken checkout (no
# tags fetched) unless it says so loudly: this gate exists to catch silence,
# so it must not itself pass by finding nothing to compare.
if [[ "$tags_found" -eq 0 ]]; then
  echo "error: no version heading in $changelog matched an existing git tag - refusing to pass on zero comparisons (are tags fetched? try: git fetch --tags)" >&2
  exit 1
fi

exit "$fail"
