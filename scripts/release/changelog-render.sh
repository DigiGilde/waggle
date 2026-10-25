#!/usr/bin/env bash
# Render the fragments in changelog.d/ (see changelog.d/README.md).
#   changelog-render.sh <version>   the '## [<version>]' section for CHANGELOG.md
#   changelog-render.sh --notes     the in-app notes, joined
#   changelog-render.sh --check     only validate the fragment names
# Fails on a fragment whose name or kind is unknown, or that is empty, so a
# mistake is caught by CI (changelog-check.sh) and not lost at release time.
# Fragments of one kind come out in the order they landed (the commit that
# added each one), so the changelog reads in the order things happened; one
# not committed yet comes last. Ties go by file name.
# Reads FRAGMENTS_DIR (default changelog.d).
set -euo pipefail
export LC_ALL=C

dir="${FRAGMENTS_DIR:-changelog.d}"

# The kinds, in the order their headings appear under a version.
KINDS=(rollout added improved fixed internal)
# A case, not `declare -A`: macOS ships bash 3.2, and `just release-prepare`
# runs on a maintainer's machine.
heading() {
  case "$1" in
    rollout) echo "Note when rolling out" ;;
    added) echo "Added" ;;
    improved) echo "Improved" ;;
    fixed) echo "Fixed" ;;
    internal) echo "Under the hood" ;;
  esac
}
NAME='^[a-z0-9][a-z0-9-]*\.(rollout|added|improved|fixed|internal|note)\.md$'

# Every line of a file except its trailing blank ones.
trimmed() {
  awk '{ line[NR] = $0 } END { n = NR; while (n > 0 && line[n] ~ /^[[:space:]]*$/) n--; for (i = 1; i <= n; i++) print line[i] }' "$1"
}

# The given files, the one whose adding commit is oldest first.
landed() {
  local f t
  for f in "$@"; do
    t="$(git log --diff-filter=A --format=%ct -- "$f" 2>/dev/null | tail -n1 || true)"
    printf '%s\t%s\n' "${t:-9999999999}" "$f"
  done | sort -t $'\t' -k1,1n -k2,2 | cut -f2-
}

bad=0
shopt -s nullglob
for f in "$dir"/*; do
  name="$(basename "$f")"
  [[ "$name" == README.md ]] && continue
  if [[ ! -f "$f" || ! "$name" =~ $NAME ]]; then
    echo "error: $f: not <slug>.<kind>.md with kind one of ${KINDS[*]} note" >&2
    bad=1
  elif ! command grep -q '[^[:space:]]' "$f"; then
    echo "error: $f is empty" >&2
    bad=1
  fi
done
[[ $bad == 0 ]] || exit 1

case "${1:-}" in
  --check)
    ;;
  --notes)
    notes=("$dir"/*.note.md)
    [[ ${#notes[@]} -gt 0 ]] || exit 0
    first=1
    while IFS= read -r f; do
      [[ $first == 1 ]] || echo
      first=0
      trimmed "$f"
    done < <(landed "${notes[@]}")
    ;;
  "")
    echo "error: give a version, --notes or --check" >&2
    exit 1
    ;;
  *)
    echo "## [$1]"
    for kind in "${KINDS[@]}"; do
      files=("$dir"/*."$kind".md)
      [[ ${#files[@]} -gt 0 ]] || continue
      printf '\n### %s\n\n' "$(heading "$kind")"
      while IFS= read -r f; do
        trimmed "$f" | awk 'NR == 1 { print "- " $0; next } /^[[:space:]]*$/ { print ""; next } { print "  " $0 }'
      done < <(landed "${files[@]}")
    done
    ;;
esac
