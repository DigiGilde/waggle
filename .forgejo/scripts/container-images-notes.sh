#!/usr/bin/env bash
# Print a "Container images" markdown block for tag $1 to stdout, for appending
# to the release notes. Each service (mirrors the _container-build matrix) gets
# a clickable link to its Forgejo package page plus a pull command.
#
# Derives host/owner/repo from the Forgejo context (env), so it stays correct on
# any instance:
#   FORGEJO_SERVER_URL   e.g. https://code.overheid.nl
#   FORGEJO_REPOSITORY   e.g. robbertbos/waggle  (owner/repo)
#
# Image ref:   <host>/<owner>/<repo>/waggle-<svc>:<version>
# Package page: <server>/<owner>/-/packages/container/<repo>%2Fwaggle-<svc>/<version>
# (the package name is everything after the owner, so the '/' is URL-encoded.)
set -euo pipefail

tag="${1:-}"
if [[ -z "$tag" ]]; then
  echo "error: no tag given" >&2
  exit 1
fi

server="${FORGEJO_SERVER_URL:?error: FORGEJO_SERVER_URL not set}"
repo="${FORGEJO_REPOSITORY:?error: FORGEJO_REPOSITORY not set}"

host="${server#*://}"     # code.overheid.nl
owner="${repo%%/*}"       # robbertbos
name="${repo#*/}"         # waggle
version="${tag#v}"        # 2026.6.16

printf '## Container images\n\n'
for svc in backend frontend; do
  ref="${host}/${repo}/waggle-${svc}:${version}"
  pkg_url="${server}/${owner}/-/packages/container/${name}%2Fwaggle-${svc}/${version}"
  # The image ref is the link text: copy-pasteable and clickable in one.
  printf -- '- %s: [`%s`](%s)\n' "$svc" "$ref" "$pkg_url"
done
