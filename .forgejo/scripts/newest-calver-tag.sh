#!/usr/bin/env bash
# Print the newest CalVer tag in the repo, or nothing when there is none.
# `sort -V` orders CalVer correctly, incl. the .MICRO suffix
# (v2026.6.16 < v2026.6.16.1). Assumes tags are fetched.
set -euo pipefail

git tag -l 'v[0-9][0-9][0-9][0-9].*' | sort -V | tail -n1
