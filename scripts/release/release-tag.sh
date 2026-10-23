#!/usr/bin/env bash
# Tag the release commit that release-decide.sh finds and push the tag. The tag
# starts release-and-deploy.yaml, which creates the Forgejo release from that
# section and deploys production.
#
# The fallback for the workflow release-tag.yaml, which does this on every push
# to main. It also works after later merges: those are not part of the release
# and are not tagged. Run from the repository root, on main matching the
# release remote (release-remote.sh: origin, or RELEASE_REMOTE). The tag is
# annotated, so it is signed when tag.gpgSign is set.
set -euo pipefail

scripts="$(cd "$(dirname "$0")" && pwd)"

die() {
  echo "error: $*" >&2
  exit 1
}

[[ "$(git rev-parse --abbrev-ref HEAD)" == main ]] || die "a release is tagged on main"
remote="$(bash "$scripts/release-remote.sh")"
git fetch --quiet "$remote" main --tags
[[ "$(git rev-parse HEAD)" == "$(git rev-parse "$remote/main")" ]] \
  || die "main here is not $remote/main; pull first"

decision="$(bash "$scripts/release-decide.sh")"
read -r route tag commit <<<"$decision"
[[ "$route" == tag ]] || die "nothing to tag: the newest section in CHANGELOG.md already has its tag; prepare a release first (just release-prepare)"

git tag --annotate "$tag" --message "$tag" "$commit"
git push --quiet "$remote" "refs/tags/$tag"
echo "Pushed $tag on $(git rev-parse --short "$commit"); release-and-deploy builds and deploys it."
