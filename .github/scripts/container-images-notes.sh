#!/usr/bin/env bash
# Print a "Container images" markdown block for tag $1 to stdout, for appending
# to the release notes: per service (mirrors the _container-build matrix) the
# image ref, linked to its package page.
#
#   GITHUB_REPOSITORY   e.g. DigiGilde/waggle  (owner/repo)
#
# Image ref:    ghcr.io/<owner, lowercased>/waggle-<svc>:<version>
# Package page: https://github.com/<owner>/<repo>/pkgs/container/waggle-<svc>
set -euo pipefail

tag="${1:-}"
if [[ -z "$tag" ]]; then
  echo "error: no tag given" >&2
  exit 1
fi

repo="${GITHUB_REPOSITORY:?error: GITHUB_REPOSITORY not set}"

owner="$(tr '[:upper:]' '[:lower:]' <<<"${repo%%/*}")"
version="${tag#v}"        # 2026.6.16

printf '## Container images\n\n'
for svc in backend frontend; do
  ref="ghcr.io/${owner}/waggle-${svc}:${version}"
  # The image ref is the link text: copy-pasteable and clickable in one.
  printf -- '- %s: [`%s`](https://github.com/%s/pkgs/container/waggle-%s)\n' "$svc" "$ref" "$repo" "$svc"
done
