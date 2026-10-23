#!/usr/bin/env bash
# Validate that $1 is a CalVer tag: v<year>.<month>.<day>, plus an optional
# .<n> for a second release on the same day (e.g. v2026.5.18, v2026.5.18.1).
# Exit 1 with a clear message if the format is wrong.
set -euo pipefail

tag="${1:-}"
if [[ -z "$tag" ]]; then
  echo "error: no tag given" >&2
  exit 1
fi

if [[ ! "$tag" =~ ^v[0-9]{4}\.[0-9]{1,2}\.[0-9]{1,2}(\.[0-9]+)?$ ]]; then
  echo "error: '$tag' is not a valid CalVer tag (expected vYYYY.M.D or vYYYY.M.D.N, e.g. v2026.5.18)" >&2
  exit 1
fi
