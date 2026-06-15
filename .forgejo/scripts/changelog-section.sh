#!/usr/bin/env bash
# Print the CHANGELOG.md section for $1 to stdout. The header must start with
# '## [<tag>]' exactly (e.g. '## [v2026.5.18]').
# Exit 1 if the section is missing or empty after trimming blank lines.
set -euo pipefail

tag="${1:-}"
if [[ -z "$tag" ]]; then
  echo "error: no tag given" >&2
  exit 1
fi

changelog="${CHANGELOG_FILE:-CHANGELOG.md}"
if [[ ! -f "$changelog" ]]; then
  echo "error: $changelog not found" >&2
  exit 1
fi

# awk: start buffering after the '## [<tag>]' header; stop at the next '## '
# header or at the trailing reference-link block. Trim leading/trailing blank
# lines in END.
section="$(awk -v hdr="## [$tag]" '
  index($0, hdr) == 1 { capturing = 1; next }
  capturing && /^## / { exit }
  capturing && /^\[[^]]+\]: / { exit }
  capturing { buf[n++] = $0 }
  END {
    start = 0
    while (start < n && buf[start] ~ /^[[:space:]]*$/) start++
    end = n - 1
    while (end >= start && buf[end] ~ /^[[:space:]]*$/) end--
    for (i = start; i <= end; i++) print buf[i]
  }
' "$changelog")"

if [[ -z "$section" ]]; then
  echo "error: no changelog section for '$tag' (expected header '## [$tag]' in $changelog)" >&2
  exit 1
fi

printf '%s\n' "$section"
