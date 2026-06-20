#!/usr/bin/env bash
# Exit 1 if $1 is not the newest CalVer tag in the repo (production is
# forward-only: block re-deploying an older tag). Assumes tags are fetched.
# `sort -V` orders CalVer correctly, incl. the .MICRO suffix
# (v2026.6.16 < v2026.6.16.1).
set -euo pipefail

tag="${1:-}"
if [[ -z "$tag" ]]; then
  echo "error: no tag given" >&2
  exit 1
fi

newest="$(git tag -l 'v[0-9][0-9][0-9][0-9].*' | sort -V | tail -n1)"
if [[ -z "$newest" ]]; then
  echo "error: no CalVer tags found (is the tag fetched?)" >&2
  exit 1
fi
if [[ "$newest" != "$tag" ]]; then
  echo "error: '$tag' is not the newest CalVer tag (newest: '$newest'); production is forward-only" >&2
  exit 1
fi
