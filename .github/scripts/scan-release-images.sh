#!/bin/sh
# Scan the images of the newest release with the trivy gate that
# _container-build.yaml applies when they are built, so a CVE published after
# the release is still caught.
#
# Needs GITHUB_API_URL, GITHUB_REPOSITORY and GHCR_NAMESPACE, and a trivy
# whose vulnerability DB is already downloaded (--skip-db-update).
#
# POSIX sh and wget, so it also runs in the alpine trivy image.
# Fails closed: a release it cannot resolve, a tag that is not CalVer or an empty
# namespace is an error, never a pass. Both images are scanned even when the first
# one fails.
set -eu

die() {
  echo "scan-release-images: $*" >&2
  exit 1
}

[ -n "${GITHUB_API_URL:-}" ] || die "GITHUB_API_URL is empty or unset"
[ -n "${GITHUB_REPOSITORY:-}" ] || die "GITHUB_REPOSITORY is empty or unset"
[ -n "${GHCR_NAMESPACE:-}" ] || die "GHCR_NAMESPACE is empty or unset, there is no image to scan"

api="${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}/releases/latest"
release="$(wget -qO- -T 30 "$api")" || die "cannot fetch the latest release from ${api}"

tag="$(printf '%s\n' "$release" |
  grep -o '"tag_name"[[:space:]]*:[[:space:]]*"[^"]*"' |
  head -n 1 |
  sed 's/.*"\([^"]*\)"$/\1/')"
[ -n "$tag" ] || die "no tag_name in the answer from ${api}"
printf '%s\n' "$tag" | grep -Eq '^v[0-9]{4}\.[0-9]{1,2}\.[0-9]{1,2}(\.[0-9]+)?$' ||
  die "'${tag}' is not a CalVer tag (expected vYYYY.M.D or vYYYY.M.D.N)"

version="${tag#v}"
# Lower-cased: a GitHub owner may carry capitals, an OCI name may not.
owner="$(printf '%s' "$GHCR_NAMESPACE" | tr '[:upper:]' '[:lower:]')"
# The last release from before the move to DigiGilde, never republished there.
[ "$version" != 2026.12.22 ] || owner=robbertbos

status=0
for service in backend frontend; do
  ref="ghcr.io/${owner}/waggle-${service}:${version}"
  echo "scan-release-images: scanning ${ref} (release ${tag})"
  if trivy image --image-src remote --skip-db-update --no-progress \
    --severity HIGH,CRITICAL --exit-code 1 --ignore-unfixed "$ref"; then
    echo "ok   - ${ref}"
  else
    echo "FAIL - ${ref}" >&2
    status=1
  fi
done

if [ "$status" -ne 0 ]; then
  echo "scan-release-images: release ${tag} has a finding or could not be scanned; a new release rebuilds the images with upgraded packages" >&2
fi
exit "$status"
