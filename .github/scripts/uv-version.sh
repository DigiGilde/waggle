#!/usr/bin/env bash
# Print the uv version containers/backend/Containerfile builds with, the one
# place it is pinned. Run from the repository root.
set -euo pipefail

version="$(sed -n 's#^FROM ghcr\.io/astral-sh/uv:\([0-9.]*\)@.*#\1#p' containers/backend/Containerfile)"
if [[ -z "$version" ]]; then
  echo "error: no pinned uv image in containers/backend/Containerfile" >&2
  exit 1
fi
echo "$version"
