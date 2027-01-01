#!/usr/bin/env bash
# Lightweight tests for the release scripts. Exit 0 if all pass, 1 otherwise.
# Runnable from any directory: cd to repo root (two levels above this script).
set -uo pipefail
cd "$(dirname "$0")/../.." || exit 1

fail=0

# The tests commit and tag in throwaway repos; a host that signs by default
# would sign there too, and turns a plain `git tag` into one that needs a message.
export GIT_CONFIG_COUNT=3
export GIT_CONFIG_KEY_0=commit.gpgsign GIT_CONFIG_VALUE_0=false
export GIT_CONFIG_KEY_1=tag.gpgSign GIT_CONFIG_VALUE_1=false
export GIT_CONFIG_KEY_2=init.defaultBranch GIT_CONFIG_VALUE_2=beta
# check <description> <pass|fail> <command...>
check() {
  local desc="$1" expect="$2"; shift 2
  local got
  if "$@" >/dev/null 2>&1; then got=pass; else got=fail; fi
  if [[ "$got" == "$expect" ]]; then
    echo "ok   - $desc"
  else
    echo "FAIL - $desc (expected $expect, got $got)"; fail=1
  fi
}

V=scripts/release/validate-calver-tag.sh

check "validate accepts v2026.5.18"   pass bash "$V" v2026.5.18
check "validate accepts v2026.12.31"  pass bash "$V" v2026.12.31
check "validate accepts v2026.5.18.1" pass bash "$V" v2026.5.18.1
check "validate rejects v2026.5.18.x" fail bash "$V" v2026.5.18.x
check "validate rejects v2026.5.18."  fail bash "$V" v2026.5.18.
check "validate rejects 'foo'"        fail bash "$V" foo
check "validate rejects '2026.5.18'"  fail bash "$V" 2026.5.18
check "validate rejects empty input"  fail bash "$V"

C=scripts/release/changelog-section.sh

# The section tests read a snapshot, not the checkout: a second job on the same
# runner re-checks-out CHANGELOG.md mid-run, and the read then comes back empty.
snapshot="$(mktemp -d)/CHANGELOG.md"
for _ in 1 2 3 4 5; do
  cp CHANGELOG.md "$snapshot" 2>/dev/null
  [[ -s "$snapshot" ]] && break
  sleep 1
done
if [[ ! -s "$snapshot" ]]; then
  echo "FAIL - could not snapshot CHANGELOG.md"; exit 1
fi
CS=(env "CHANGELOG_FILE=$snapshot" bash "$C")

check "changelog finds v2026.5.18"        pass "${CS[@]}" v2026.5.18
check "changelog finds v2026.5.12"        pass "${CS[@]}" v2026.5.12
check "changelog fails on unknown tag"    fail "${CS[@]}" v2099.1.1
check "changelog fails on empty input"    fail "${CS[@]}"

# `command grep` bypasses a shell function/alias `grep` (some dev shells shadow
# it), so these asserts are deterministic in CI and locally.

# Not `cmd | grep -q`: grep exits at its first match, and under pipefail the
# writer's SIGPIPE (141) then fails the pipeline.
section_5_18="$("${CS[@]}" v2026.5.18)"
section_5_12="$("${CS[@]}" v2026.5.12)"

# Content assert: the v2026.5.18 section is non-empty and has no header line.
if command grep -q '[^[:space:]]' <<<"$section_5_18"; then
  echo "ok   - v2026.5.18 section is non-empty"
else
  echo "FAIL - v2026.5.18 section is empty"; fail=1
fi
if command grep -q '^## ' <<<"$section_5_18"; then
  echo "FAIL - v2026.5.18 section contains a ##-header (not allowed)"; fail=1
else
  echo "ok   - v2026.5.18 section has no ##-header"
fi

# The LAST section (v2026.5.12) runs to EOF; the reference-link block at the
# bottom of CHANGELOG.md must NOT leak into the notes.
if command grep -qE '^\[[^]]+\]: ' <<<"$section_5_12"; then
  echo "FAIL - v2026.5.12 section contains reference-link lines (not allowed)"; fail=1
else
  echo "ok   - v2026.5.12 section has no reference-link lines"
fi

I=.github/scripts/container-images-notes.sh
export GITHUB_REPOSITORY=DigiGilde/waggle

check "images accepts v2026.6.16"            pass bash "$I" v2026.6.16
check "images fails on empty tag"            fail bash "$I"
check "images fails without repository env"  fail env -u GITHUB_REPOSITORY bash "$I" v2026.6.16

# Content: the ref-as-link form `[`<ref>`](<package-url>)`, per service - the
# backticked image ref (strips the leading v, lowercases the owner) linking to the
# package page.
img="$(bash "$I" v2026.6.16)"
for svc in backend frontend; do
  if command grep -qF "[\`ghcr.io/digigilde/waggle-${svc}:2026.6.16\`](https://github.com/DigiGilde/waggle/pkgs/container/waggle-${svc})" <<<"$img"; then
    echo "ok   - images block has ref-as-link for ${svc}"
  else
    echo "FAIL - images block missing ref-as-link for ${svc}"; fail=1
  fi
done

P=.github/scripts/assert-public-image.sh

check "public-image fails on no args"       fail bash "$P"
check "public-image rejects a non-ghcr ref" fail bash "$P" docker.io/o/waggle-backend:1.0
check "public-image rejects a ref w/o tag"  fail bash "$P" ghcr.io/owner/waggle-backend

# The pull check against a fake curl standing in for ghcr.io: an anonymous
# token per repository, and a 200 on the manifest only for a ref listed in
# PUBLIC_REFS, asked with that token and the OCI index Accept header.
# TOKEN_DOWN makes the token endpoint fail like `curl -f`.
tmp="$(mktemp -d)"
cat > "$tmp/curl" <<'EOF'
#!/usr/bin/env bash
url="${*: -1}" auth="" accept=""
while (( $# )); do
  case "$1" in
    -H) case "$2" in
          Authorization:*) auth="$2" ;;
          Accept:*) accept="$2" ;;
        esac; shift ;;
  esac
  shift
done
case "$url" in
  https://ghcr.io/token\?*)
    [[ -z "${TOKEN_DOWN:-}" ]] || exit 22
    scope="${url#*scope=repository:}"
    printf '{"token":"anon-%s"}' "${scope%:pull}" ;;
  https://ghcr.io/v2/*/manifests/*)
    path="${url#https://ghcr.io/v2/}"; name="${path%/manifests/*}"; tag="${path##*/}"
    if [[ "$auth" != "Authorization: Bearer anon-$name" ]]; then printf 401
    elif [[ "$accept" != *application/vnd.oci.image.index.v1+json* ]]; then printf 404
    elif [[ " ${PUBLIC_REFS:-} " == *" $name:$tag "* ]]; then printf 200
    else printf 401; fi ;;
  *) exit 6 ;;
esac
EOF
chmod +x "$tmp/curl"
pub() { PATH="$tmp:$PATH" PUBLIC_REFS="o/waggle-backend:1.0 o/waggle-frontend:1.0" bash "$P" "$@"; }
check "public-image passes a public ref" pass pub ghcr.io/o/waggle-backend:1.0
check "public-image passes when every ref is public" \
  pass pub ghcr.io/o/waggle-backend:1.0 ghcr.io/o/waggle-frontend:1.0
check "public-image fails a private ref" fail pub ghcr.io/o/private:1.0
check "public-image fails a tag that is not public" fail pub ghcr.io/o/waggle-backend:2.0
check "public-image fails when one of several refs is private" \
  fail pub ghcr.io/o/waggle-backend:1.0 ghcr.io/o/private:1.0
check "public-image still checks the refs after a private one" \
  pass bash -c "PATH='$tmp':\"\$PATH\" PUBLIC_REFS=o/waggle-frontend:1.0 bash '$P' \
    ghcr.io/o/private:1.0 ghcr.io/o/waggle-frontend:1.0 2>/dev/null | grep -q '^ok   - ghcr.io/o/waggle-frontend:1.0'"
check "public-image fails when the token endpoint is down" \
  fail env TOKEN_DOWN=1 PATH="$tmp:$PATH" PUBLIC_REFS="o/waggle-backend:1.0" bash "$P" ghcr.io/o/waggle-backend:1.0
rm -rf "$tmp"

# assert-newest-calver-tag.sh: tested in a throwaway repo with fabricated tags, so
# it doesn't depend on the CI checkout fetching tags. Newest of {v2026.1.5,
# v2026.6.16, v2026.6.16.1} is v2026.6.16.1.
N="$(pwd)/scripts/release/assert-newest-calver-tag.sh"
tmp="$(mktemp -d)"
(
  cd "$tmp"
  git init -q
  git config user.email t@example.test
  git config user.name test
  git commit -q --allow-empty -m seed
  git tag v2026.1.5
  git tag v2026.6.16
  git tag v2026.6.16.1
)
check "assert-newest accepts the newest tag"  pass bash -c "cd '$tmp' && bash '$N' v2026.6.16.1"
check "assert-newest rejects an older tag"    fail bash -c "cd '$tmp' && bash '$N' v2026.6.16"
check "assert-newest fails on empty input"    fail bash -c "cd '$tmp' && bash '$N'"
rm -rf "$tmp"

# changelog-frozen.sh: tested in a throwaway repo with a fabricated tag, so it
# doesn't depend on real CHANGELOG.md history (which carries one known,
# reviewed exception - see the script's own header). A section that changed
# after its tag must fail; an untouched one must pass.
F="$(pwd)/scripts/release/changelog-frozen.sh"
tmp="$(mktemp -d)"
(
  cd "$tmp"
  git init -q
  git config user.email t@example.test
  git config user.name test
  cat > CHANGELOG.md <<'EOF'
# Changelog

## [Unreleased]

## [v2000.1.1]

- Original note.
EOF
  git add CHANGELOG.md
  git commit -q -m seed
  git tag v2000.1.1
)
check "changelog-frozen passes when nothing changed after the tag" \
  pass bash -c "cd '$tmp' && CHANGELOG_FROZEN_BASELINE= bash '$F'"

# Grow the already-tagged section without moving the tag - the drift this
# script exists to catch (found for real at v2026.8.11: two commits landed
# under an already-tagged '## [v2026.8.7]' instead of Unreleased).
(
  cd "$tmp"
  cat >> CHANGELOG.md <<'EOF'
- A commit that landed after the tag but under its heading.
EOF
  git add CHANGELOG.md
  git commit -q -m "drift: grow an already-tagged section"
)
check "changelog-frozen fails when a tagged section grows after its tag" \
  fail bash -c "cd '$tmp' && CHANGELOG_FROZEN_BASELINE= bash '$F'"
rm -rf "$tmp"

tmp="$(mktemp -d)"
(
  cd "$tmp"
  git init -q
  git config user.email t@example.test
  git config user.name test
  cat > CHANGELOG.md <<'EOF'
# Changelog

## [Unreleased]

## [v2000.1.1.1]

- Original note.

## [v2000.1.1]

- Untouched, so an older script that skips .N headings still finds a tag.
EOF
  git add CHANGELOG.md
  git commit -q -m seed
  git tag v2000.1.1
  git tag v2000.1.1.1
  cat > CHANGELOG.md <<'EOF'
# Changelog

## [Unreleased]

## [v2000.1.1.1]

- Original note.
- A commit that landed after the tag but under its heading.

## [v2000.1.1]

- Untouched, so an older script that skips .N headings still finds a tag.
EOF
  git commit -q -am "drift: grow an already-tagged .N section"
)
check "changelog-frozen fails when a same-day .N section grows after its tag" \
  fail bash -c "cd '$tmp' && CHANGELOG_FROZEN_BASELINE= bash '$F'"
rm -rf "$tmp"

# A version heading with no matching tag at all (e.g. a checkout that never
# fetched tags) must not pass by finding nothing to compare - that is the
# same silence this gate exists to catch, reproduced inside the gate itself.
tmp="$(mktemp -d)"
(
  cd "$tmp"
  git init -q
  git config user.email t@example.test
  git config user.name test
  cat > CHANGELOG.md <<'EOF'
# Changelog

## [Unreleased]

## [v2000.1.1]

- Untagged note.
EOF
  git add CHANGELOG.md
  git commit -q -m seed
)
check "changelog-frozen refuses to pass when zero tags are found" \
  fail bash -c "cd '$tmp' && CHANGELOG_FROZEN_BASELINE= bash '$F'"
rm -rf "$tmp"

# The baseline exempts what was tagged before it and nothing else: the same
# drifted repository passes when the baseline reaches the tag, and still fails
# when it does not.
tmp="$(mktemp -d)"
(
  cd "$tmp"
  git init -q
  git config user.email t@example.test
  git config user.name test
  printf '# Changelog\n\n## [Unreleased]\n\n## [v2000.1.1]\n\n- Original note.\n' > CHANGELOG.md
  git add CHANGELOG.md
  git commit -q -m seed
  git tag v2000.1.1
  printf -- '- Drift under an already-tagged heading.\n' >> CHANGELOG.md
  git add CHANGELOG.md
  git commit -q -m drift
)
baseline="$(cd "$tmp" && git rev-parse HEAD)"
check "changelog-frozen exempts a tag reachable from the baseline" \
  pass bash -c "cd '$tmp' && CHANGELOG_FROZEN_BASELINE='$baseline' bash '$F'"
check "changelog-frozen ignores a baseline this checkout does not have" \
  fail bash -c "cd '$tmp' && CHANGELOG_FROZEN_BASELINE=0000000 bash '$F'"
rm -rf "$tmp"

check "changelog-frozen passes on this repo's real CHANGELOG.md" \
  pass env "CHANGELOG_FILE=$snapshot" bash "$F"

ROOT="$(pwd)"

SEED_CHANGELOG=$'# Changelog\n\nIntro.\n\n## [v2000.1.1]\n\n### Fixed\n\n- Old.\n\n[unreleased]: https://x.test/r/compare/v2000.1.1...beta\n[v2000.1.1]: https://x.test/r/releases/tag/v2000.1.1'

# release-remote.sh: every way of writing the repository's URL counts, a mirror
# does not.
RR="$ROOT/scripts/release/release-remote.sh"
tmp="$(mktemp -d)"
(
  cd "$tmp" && git init -q
  printf '%s\n' '[v2000.1.1]: https://github.com/DigiGilde/waggle/releases/tag/v2000.1.1' > CHANGELOG.md
)
remote_is() {
  local desc="$1" url="$2" want="$3"
  git -C "$tmp" remote remove origin 2>/dev/null || true
  git -C "$tmp" remote add origin "$url"
  check "release-remote: $desc" "$want" bash -c "cd '$tmp' && bash '$RR'"
}
remote_is "https with .git" https://github.com/DigiGilde/waggle.git pass
remote_is "ssh with a port" ssh://git@github.com:22/DigiGilde/waggle.git pass
remote_is "scp style" git@github.com:DigiGilde/waggle.git pass
remote_is "another case" https://GitHub.com/digigilde/Waggle pass
remote_is "a GitHub mirror is refused" https://github.com/robbertbos/waggle.git fail
remote_is "another repository on the same host is refused" https://github.com/DigiGilde/other.git fail
rm -rf "$tmp"

# next-calver-tag.sh: RELEASE_DATE pins today.
NX="$ROOT/scripts/release/next-calver-tag.sh"
tmp="$(mktemp -d)"
(
  cd "$tmp" && git init -q && git config user.email t@example.test && git config user.name test
  printf '%s\n' "$SEED_CHANGELOG" > CHANGELOG.md
  git add -A && git commit -q -m seed && git tag v2000.1.1
)
next_is() {
  local desc="$1" want="$2" got
  shift 2
  got="$(cd "$tmp" && env "$@" bash "$NX" 2>/dev/null)"
  if [[ "$got" == "$want" ]]; then
    echo "ok   - next tag: $desc"
  else
    echo "FAIL - next tag: $desc (expected '$want', got '$got')"; fail=1
  fi
}
next_is "today when nothing has it" v2000.2.2 RELEASE_DATE=2000.2.2
(cd "$tmp" && git tag v2000.2.2)
next_is "a second release today gets .1" v2000.2.2.1 RELEASE_DATE=2000.2.2
printf '%s\n' "## [v2000.2.2.1]" >> "$tmp/CHANGELOG.md"
next_is "a section prepared but not tagged counts as taken" v2000.2.2.2 RELEASE_DATE=2000.2.2
check "next tag refuses a date before the newest tag" \
  fail bash -c "cd '$tmp' && RELEASE_DATE=2000.1.1 bash '$NX'"
rm -rf "$tmp"

# release-decide.sh: whether there is a release to tag, and on which commit.
# Each case starts from a throwaway repo whose first commit is v2000.1.1.
D="$ROOT/scripts/release/release-decide.sh"
OLD=$'## [v2000.1.1]\n\n### Fixed\n\n- Old.'
RELEASED=$'# Changelog\n\n## [v2000.2.2]\n\n### Added\n\n- New.\n\n'"$OLD"
decide_base() {
  local repo
  repo="$(mktemp -d)"
  (
    cd "$repo" && git init -q && git config user.email t@example.test && git config user.name test
    mkdir changelog.d && cp "$ROOT/changelog.d/README.md" changelog.d/
    printf '%s\n' $'# Changelog\n\n'"$OLD" > CHANGELOG.md
    git add -A && git commit -q -m base && git tag v2000.1.1
  )
  echo "$repo"
}
# commit_in <repo> <message> [<changelog body>] [<fragment>]
commit_in() {
  (
    cd "$1"
    [[ -z "${3:-}" ]] || printf '%s\n' "$3" > CHANGELOG.md
    [[ -z "${4:-}" ]] || printf 'Something.\n' > "changelog.d/$4"
    git add -A && git commit -q --allow-empty -m "$2"
  )
}
# release_in <repo> <changelog body> [<fragment>]: a merged release PR, prepared
# from BASE, or else from the commit it lands on.
release_in() {
  echo "${BASE:-$(git -C "$1" rev-parse HEAD)}" > "$1/changelog.d/.release-base"
  commit_in "$1" "Release v2000.2.2" "$2" "${3:-}"
}
decide_is() {
  local desc="$1" repo="$2" want="$3" got
  got="$(cd "$repo" && bash "$D" 2>/dev/null)"
  if [[ "$got" == "$want" ]]; then
    echo "ok   - decide: $desc"
  else
    echo "FAIL - decide: $desc (expected '$want', got '$got')"; fail=1
  fi
  rm -rf "$repo"
}
head_of() { git -C "$1" rev-parse "${2:-HEAD}"; }

r="$(decide_base)"
release_in "$r" "$RELEASED"
decide_is "a merged release PR is tagged on its own commit" "$r" "tag v2000.2.2 $(head_of "$r")"

r="$(decide_base)"
commit_in "$r" ordinary "" thing.added.md
decide_is "an ordinary merge with a fragment is not a release" "$r" "none -"

r="$(decide_base)"
decide_is "a tagged newest section is not a release" "$r" "none -"

r="$(decide_base)"
commit_in "$r" older $'# Changelog\n\n## [v2000.1.0]\n\n- Older.\n\n'"$OLD"
decide_is "an untagged section older than the newest tag is never tagged" "$r" "none -"

r="$(decide_base)"
release_in "$r" "$RELEASED"
release="$(head_of "$r")"
commit_in "$r" "merged later" "" late.fixed.md
decide_is "a merge after the release PR leaves the tag on the release commit" "$r" "tag v2000.2.2 $release"

r="$(decide_base)"
release_in "$r" "$RELEASED"
release="$(head_of "$r")"
commit_in "$r" "merged later, without a fragment"
decide_is "a later merge without a fragment is not part of the release either" "$r" "tag v2000.2.2 $release"

r="$(decide_base)"
prepared="$(head_of "$r")"
commit_in "$r" "merged meanwhile, without a fragment"
BASE="$prepared" release_in "$r" "$RELEASED"
said="$(cd "$r" && bash "$D" 2>&1)"
check "decide names what was merged while the release PR was open" \
  pass command grep -q '^  [0-9a-f]* merged meanwhile, without a fragment$' <<<"$said"
decide_is "a release PR that missed a merge without a fragment fails" "$r" ""

r="$(decide_base)"
prepared="$(head_of "$r")"
commit_in "$r" "merged meanwhile"
BASE="$prepared" release_in "$r" "$RELEASED"
release_in "$r" "$RELEASED"
decide_is "a release prepared again after that is tagged on its second PR" "$r" "tag v2000.2.2 $(head_of "$r")"

r="$(decide_base)"
commit_in "$r" "Release v2000.2.2" "$RELEASED"
decide_is "a release that does not say what it was prepared from fails" "$r" ""

r="$(decide_base)"
(cd "$r" && git switch -q -c release/v2000.2.2)
release_in "$r" "$RELEASED"
commit_in "$r" "Reword the release" "${RELEASED/New./New, reworded.}"
(cd "$r" && git switch -q beta && git merge -q --squash release/v2000.2.2 >/dev/null && git commit -q -m "Release v2000.2.2 (#1)")
decide_is "an edit in the release PR is part of the tagged commit" "$r" "tag v2000.2.2 $(head_of "$r")"

r="$(decide_base)"
(cd "$r" && git switch -q -c release/v2000.2.2)
release_in "$r" "$RELEASED"
(cd "$r" && git switch -q beta)
commit_in "$r" "merged meanwhile, without a fragment"
(cd "$r" && git merge -q --no-ff -m "Merge release" release/v2000.2.2)
decide_is "a merge commit does not hide what was merged meanwhile" "$r" ""

r="$(decide_base)"
(cd "$r" && git switch -q -c release/v2000.2.2)
release_in "$r" "$RELEASED"
(cd "$r" && git switch -q beta && git merge -q --no-ff -m "Merge release" release/v2000.2.2)
decide_is "a release PR merged with a merge commit is tagged on that merge" "$r" "tag v2000.2.2 $(head_of "$r")"

r="$(decide_base)"
(cd "$r" && git switch -q -c release/v2000.2.2)
release_in "$r" "$RELEASED"
(cd "$r" && git switch -q beta)
commit_in "$r" "merged meanwhile" "" meanwhile.fixed.md
(cd "$r" && git merge -q --no-ff -m "Merge release" release/v2000.2.2)
decide_is "a release PR that missed a fragment merged meanwhile fails" "$r" ""

r="$(decide_base)"
release_in "$r" "$RELEASED" stray.fixed.md
decide_is "a release commit that carries a fragment itself fails" "$r" ""

r="$(decide_base)"
commit_in "$r" malformed $'# Changelog\n\n## [v2000.2]\n\n- New.\n\n'"$OLD"
decide_is "a malformed newest heading fails instead of guessing" "$r" ""

r="$(decide_base)"
(cd "$r" && git rm -q CHANGELOG.md && git commit -q -m gone)
decide_is "a commit without CHANGELOG.md fails" "$r" ""

# The fixtures above fit in a pipe buffer; this repo's CHANGELOG.md does not.
check "decide runs on this repo's real CHANGELOG.md" pass bash "$D"

# changelog-render.sh: kinds in their fixed order, file-name order within one
# when nothing is committed (this is no repo), multi-line fragments indented.
CR="$ROOT/scripts/release/changelog-render.sh"
frag="$(mktemp -d)"
cp "$ROOT/changelog.d/README.md" "$frag/"
printf 'Under the hood.\n' > "$frag/b.internal.md"
printf 'Second fix.\n\n' > "$frag/b.fixed.md"
printf 'First fix,\nover two lines.\n' > "$frag/a.fixed.md"
printf 'Run the query first.\n' > "$frag/a.rollout.md"
printf '#### Nieuw\n\nTekst.\n' > "$frag/a.note.md"
want=$'## [v2000.2.2]\n\n### Note when rolling out\n\n- Run the query first.\n\n### Fixed\n\n- First fix,\n  over two lines.\n- Second fix.\n\n### Under the hood\n\n- Under the hood.'
if [[ "$(FRAGMENTS_DIR="$frag" bash "$CR" v2000.2.2)" == "$want" ]]; then
  echo "ok   - render orders kinds and fragments, and indents continuation lines"
else
  echo "FAIL - render wrote an unexpected section:"; diff <(printf '%s\n' "$want") <(FRAGMENTS_DIR="$frag" bash "$CR" v2000.2.2); fail=1
fi
check "render leaves the in-app notes out of the changelog" \
  fail bash -c "FRAGMENTS_DIR='$frag' bash '$CR' v2000.2.2 | grep -q Nieuw"
check "render --notes prints only the in-app notes" \
  pass test "$(FRAGMENTS_DIR="$frag" bash "$CR" --notes)" = $'#### Nieuw\n\nTekst.'
check "render --check passes on well-named fragments" pass env FRAGMENTS_DIR="$frag" bash "$CR" --check
touch "$frag/c.feature.md"
check "render --check fails on an unknown kind" fail env FRAGMENTS_DIR="$frag" bash "$CR" --check
rm "$frag/c.feature.md"
printf 'x\n' > "$frag/Upper_Case.fixed.md"
check "render --check fails on a name that is not a branch slug" fail env FRAGMENTS_DIR="$frag" bash "$CR" --check
rm "$frag/Upper_Case.fixed.md"
printf '\n \n' > "$frag/empty.fixed.md"
check "render --check fails on an empty fragment" fail env FRAGMENTS_DIR="$frag" bash "$CR" --check
rm -rf "$frag"

# In a repo, the commit that added a fragment decides its place, not its name;
# one not committed yet comes last.
tmp="$(mktemp -d)"
(
  cd "$tmp" && git init -q && git config user.email t@example.test && git config user.name test
  mkdir changelog.d
  printf 'Merged first.\n' > changelog.d/zz.fixed.md
  git add -A && GIT_COMMITTER_DATE='2000-01-01T00:00:00Z' git commit -q -m first
  printf 'Merged second.\n' > changelog.d/aa.fixed.md
  git add -A && GIT_COMMITTER_DATE='2000-01-02T00:00:00Z' git commit -q -m second
  printf 'Not committed.\n' > changelog.d/00.fixed.md
)
check "render orders a kind by when each fragment was merged" \
  pass test "$(cd "$tmp" && bash "$CR" v1 | command grep '^- ')" = $'- Merged first.\n- Merged second.\n- Not committed.'
rm -rf "$tmp"

# A checkout with a bare origin, as a maintainer's has: release-prepare and
# release-tag both compare beta with origin/beta.
make_checkout() {
  local base="$1"
  git init -q --bare "$base/origin.git"
  git clone -q "$base/origin.git" "$base/work" 2>/dev/null
  (
    cd "$base/work"
    git config user.email t@example.test && git config user.name test
    # origin is the repository CHANGELOG.md links to, as release-remote.sh
    # demands; insteadOf sends it to the bare repo.
    git config url."$base/origin.git".insteadOf https://x.test/r
    git remote set-url origin https://x.test/r
    mkdir -p changelog.d frontend/src/content/releases
    cp "$ROOT/changelog.d/README.md" changelog.d/
    printf '%s\n' "$SEED_CHANGELOG" > CHANGELOG.md
    printf 'A reply you type is kept as a concept,\nso reading the message no longer loses it.\n' > changelog.d/reply-drafts.added.md
    printf 'The release is cut by hand.\n' > changelog.d/manual-releases.internal.md
    printf '#### Concepten\n\nJe antwoord blijft bewaard.\n\n' > changelog.d/reply-drafts.note.md
    printf '#### Bijlagen\n\nBekijk ze direct.\n' > changelog.d/attachments.note.md
    git add -A && git commit -q -m seed && git tag v2000.1.1
    git push -q origin beta --tags
  )
}

RP="$ROOT/scripts/release/release-prepare.sh"
RT="$ROOT/scripts/release/release-tag.sh"

# A fake gh stands in for GitHub: it logs its arguments, one per line, and
# fails when GH_FAILS is set.
fake="$(mktemp -d)"
cat > "$fake/gh" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "$@" > "$GH_LOG"
[[ -z "${GH_FAILS:-}" ]]
EOF
chmod +x "$fake/gh"
export GH_LOG="$fake/args" PATH="$fake:$PATH"

base="$(mktemp -d)"
make_checkout "$base"
(
  cd "$base/work"
  git rm -q changelog.d/*.added.md changelog.d/*.internal.md
  git commit -q -m empty && git push -q origin beta
)
check "prepare refuses when there are only in-app notes" \
  fail bash -c "cd '$base/work' && RELEASE_DATE=2000.2.2 bash '$RP'"
rm -rf "$base"

base="$(mktemp -d)"
make_checkout "$base"
(
  cd "$base/work"
  git rm -q changelog.d/*.note.md
  printf 'Run the migration check first.\n' > changelog.d/migrate.rollout.md
  git add -A && git commit -q -m 'no notes, a rollout' && git push -q origin beta
)
out="$(cd "$base/work" && RELEASE_DATE=2000.2.2 bash "$RP" 2>&1)"
if command grep -q 'Note when rolling out: do the work' <<<"$out"; then
  echo "ok   - prepare warns that the release has a Note when rolling out"
else
  echo "FAIL - prepare did not warn about the rollout note:"; echo "$out"; fail=1
fi
check "prepare succeeds without in-app notes" \
  pass test "$(cd "$base/work" && git log -1 --format=%s)" = "Release v2000.2.2"
check "prepare writes no in-app notes then" \
  fail test -e "$base/work/frontend/src/content/releases/2000.2.2.md"
if command grep -q '^  reply-drafts$' <<<"$out"; then
  echo "ok   - prepare names an addition that has no in-app note"
else
  echo "FAIL - prepare did not name reply-drafts as an addition without a note:"; echo "$out"; fail=1
fi
check "prepare says in the PR that there are no in-app notes" \
  pass command grep -q '^Changelog section for v2000.2.2, built' "$GH_LOG"
check "prepare puts the Note when rolling out in the PR" \
  pass command grep -q 'Note when rolling out: do the work it describes before merging' "$GH_LOG"
rm -rf "$base"

base="$(mktemp -d)"
make_checkout "$base"
# Every directory with a gh in it goes, the fake one and a real one alike.
no_gh="$(tr ':' '\n' <<<"$PATH" | while IFS= read -r d; do [[ -x "$d/gh" ]] || printf '%s:' "$d"; done)"
check "prepare refuses without gh" \
  fail env PATH="${no_gh%:}" bash -c "cd '$base/work' && RELEASE_DATE=2000.2.2 bash '$RP'"
check "prepare refuses without gh before it creates the branch" \
  fail git -C "$base/work" rev-parse -q --verify refs/heads/release/v2000.2.2
out="$(cd "$base/work" && GH_FAILS=1 RELEASE_DATE=2000.2.2 bash "$RP" 2>&1)"
check "prepare fails when gh cannot open the PR" pass test $? -ne 0
check "prepare has pushed the branch before gh fails" \
  pass git -C "$base/origin.git" rev-parse -q --verify refs/heads/release/v2000.2.2
check "prepare says to open the PR by hand when gh fails" \
  pass command grep -q 'open it by hand' <<<"$out"
rm -rf "$base"

base="$(mktemp -d)"
make_checkout "$base"
w="$base/work"
touch "$w/stray"
check "prepare refuses uncommitted changes" fail bash -c "cd '$w' && RELEASE_DATE=2000.2.2 bash '$RP'"
rm "$w/stray"
(cd "$w" && git switch -q -c side)
check "prepare refuses a branch other than beta" fail bash -c "cd '$w' && RELEASE_DATE=2000.2.2 bash '$RP'"
(cd "$w" && git switch -q beta && git branch -q -D side)
(cd "$w" && git branch release/v2000.2.2)
check "prepare refuses when release/<tag> is left from an earlier attempt" \
  fail bash -c "cd '$w' && RELEASE_DATE=2000.2.2 bash '$RP'"
(cd "$w" && git branch -q -D release/v2000.2.2)

# A checkout whose origin is a mirror must not fetch the wrong beta or push a
# tag where nothing deploys.
(cd "$w" && git remote rename origin upstream && git remote add origin https://github.test/someone/mirror)
check "prepare refuses an origin that is not the repository CHANGELOG.md links to" \
  fail bash -c "cd '$w' && RELEASE_DATE=2000.2.2 bash '$RP'"
check "release-remote names the remote given in RELEASE_REMOTE" \
  pass test "$(cd "$w" && RELEASE_REMOTE=upstream bash "$ROOT/scripts/release/release-remote.sh")" = upstream
(cd "$w" && git remote remove origin && git remote rename upstream origin)

check "prepare succeeds" pass bash -c "cd '$w' && RELEASE_DATE=2000.2.2 bash '$RP'"
check "prepare pushes release/v2000.2.2 to origin" \
  pass test "$(git -C "$base/origin.git" rev-parse -q --verify refs/heads/release/v2000.2.2)" = "$(git -C "$w" rev-parse HEAD)"
want=$'pr\ncreate\n--base\nbeta\n--head\nrelease/v2000.2.2\n--title\nRelease v2000.2.2\n--body\nChangelog section and in-app note for v2000.2.2, built from the fragments in `changelog.d/`. Merging this releases: the release-tag workflow tags it and production follows. A PR merged into `beta` before this one stops the release.'
if [[ "$(cat "$GH_LOG" 2>/dev/null)" == "$want" ]]; then
  echo "ok   - prepare opens the release PR from release/v2000.2.2 into beta"
else
  echo "FAIL - prepare called gh unexpectedly:"; diff <(printf '%s\n' "$want") "$GH_LOG"; fail=1
fi
check "prepare works on branch release/v2000.2.2" \
  pass test "$(cd "$w" && git rev-parse --abbrev-ref HEAD)" = release/v2000.2.2
check "prepare commits it as 'Release v2000.2.2'" \
  pass test "$(cd "$w" && git log -1 --format=%s)" = "Release v2000.2.2"
check "prepare leaves nothing uncommitted" pass test -z "$(cd "$w" && git status --porcelain)"
want=$'# Changelog\n\nIntro.\n\n## [v2000.2.2]\n\n### Added\n\n- A reply you type is kept as a concept,\n  so reading the message no longer loses it.\n\n### Under the hood\n\n- The release is cut by hand.\n\n## [v2000.1.1]\n\n### Fixed\n\n- Old.\n\n[unreleased]: https://x.test/r/compare/v2000.2.2...beta\n[v2000.2.2]: https://x.test/r/releases/tag/v2000.2.2\n[v2000.1.1]: https://x.test/r/releases/tag/v2000.1.1'
if [[ "$(cat "$w/CHANGELOG.md")" == "$want" ]]; then
  echo "ok   - prepare writes the section above the newest version, and its link"
else
  echo "FAIL - prepare wrote an unexpected CHANGELOG.md:"; diff <(printf '%s\n' "$want") "$w/CHANGELOG.md"; fail=1
fi
want=$'#### Bijlagen\n\nBekijk ze direct.\n\n#### Concepten\n\nJe antwoord blijft bewaard.'
if [[ "$(cat "$w/frontend/src/content/releases/2000.2.2.md" 2>/dev/null)" == "$want" ]]; then
  echo "ok   - prepare joins the in-app notes into 2000.2.2.md"
else
  echo "FAIL - prepare wrote unexpected in-app notes:"; diff <(printf '%s\n' "$want") "$w/frontend/src/content/releases/2000.2.2.md"; fail=1
fi
check "prepare deletes every fragment" \
  pass test -z "$(find "$w/changelog.d" -name '*.md' ! -name README.md)"
check "prepare records the beta commit it started from" \
  pass test "$(cat "$w/changelog.d/.release-base")" = "$(git -C "$w" rev-parse beta)"
check "prepare keeps changelog.d/README.md" pass test -f "$w/changelog.d/README.md"
check "prepare output is what changelog-section reads" \
  pass env "CHANGELOG_FILE=$w/CHANGELOG.md" bash "$C" v2000.2.2
check "the prepared changelog passes changelog-check" \
  pass bash -c "cd '$w' && bash '$ROOT/scripts/release/changelog-check.sh'"
check "tag refuses a branch other than beta" fail bash -c "cd '$w' && bash '$RT'"

# The release PR is merged: beta carries the release commit.
(cd "$w" && git switch -q beta && git merge -q --ff-only release/v2000.2.2 && git push -q origin beta)
(cd "$w" && git reset -q --hard HEAD~1)
check "tag refuses while beta is behind origin" fail bash -c "cd '$w' && bash '$RT'"
(cd "$w" && git reset -q --hard origin/beta)
release_commit="$(git -C "$w" rev-parse HEAD)"
# The tag was not set in time, and an ordinary PR merged meanwhile.
printf 'Merged after the release PR.\n' > "$w/changelog.d/late.fixed.md"
(cd "$w" && git add -A && git commit -q -m late && git push -q origin beta)
check "tag succeeds after a later merge" pass bash -c "cd '$w' && bash '$RT'"
check "tag pushes v2000.2.2 to origin" \
  pass git -C "$base/origin.git" rev-parse -q --verify refs/tags/v2000.2.2
check "tag puts v2000.2.2 on the release commit, not on the later merge" \
  pass test "$(git -C "$base/origin.git" rev-list -n1 v2000.2.2)" = "$release_commit"
check "tag refuses a release that is already tagged" fail bash -c "cd '$w' && bash '$RT'"
rm -rf "$base"

# A PR without a fragment lands while the release PR is open: the release stops,
# and preparing it again offers the same tag with that PR named.
base="$(mktemp -d)"
make_checkout "$base"
w="$base/work"
(cd "$w" && RELEASE_DATE=2000.2.2 bash "$RP" >/dev/null 2>&1)
squash_release() {
  (cd "$w" && git switch -q beta && git merge -q --squash release/v2000.2.2 >/dev/null \
    && git commit -q -m "Release v2000.2.2 (#$1)" && git push -q origin beta && git branch -q -D release/v2000.2.2 \
    && git push -q origin --delete release/v2000.2.2)
}
(cd "$w" && git switch -q beta && git commit -q --allow-empty -m "Slipped in (#7)" && git push -q origin beta)
squash_release 8
check "tag refuses a release that something slipped into" fail bash -c "cd '$w' && bash '$RT'"
check "prepare refuses another tag for the stopped release" \
  fail bash -c "cd '$w' && RELEASE_DATE=2000.2.3 bash '$RP' v2000.2.3"
check "prepare offers the stopped release again" pass bash -c "cd '$w' && RELEASE_DATE=2000.2.3 bash '$RP'"
check "prepare keeps the stopped release's tag" \
  pass test "$(git -C "$w" rev-parse --abbrev-ref HEAD)" = release/v2000.2.2
check "prepare names in the PR what slipped in" pass command grep -qxF -- '- Slipped in (#7)' "$GH_LOG"
squash_release 9
check "prepare refuses while the release only needs its tag" \
  fail bash -c "cd '$w' && RELEASE_DATE=2000.2.3 bash '$RP'"
check "tag accepts the release that was prepared again" pass bash -c "cd '$w' && bash '$RT'"
check "tag puts it on the second release PR" \
  pass test "$(git -C "$base/origin.git" rev-list -n1 v2000.2.2)" = "$(git -C "$w" rev-parse HEAD)"
rm -rf "$base" "$fake"

# changelog-check.sh
CK="$ROOT/scripts/release/changelog-check.sh"
tmp="$(mktemp -d)"
mkdir -p "$tmp/changelog.d" "$tmp/frontend/src/content/releases"
cp "$ROOT/changelog.d/README.md" "$tmp/changelog.d/"
printf '%s\n' "$SEED_CHANGELOG" > "$tmp/CHANGELOG.md"
printf 'Something new.\n' > "$tmp/changelog.d/thing.added.md"
check "changelog-check passes on well-named fragments" pass bash -c "cd '$tmp' && bash '$CK'"
touch "$tmp/changelog.d/thing.feature.md"
check "changelog-check fails on an unknown kind" fail bash -c "cd '$tmp' && bash '$CK'"
rm "$tmp/changelog.d/thing.feature.md"
# awk, not sed: `\n` in a sed replacement is not POSIX.
after_intro() { printf '%s\n' "$SEED_CHANGELOG" | awk -v add="$1" '{ print } /^Intro\.$/ { print ""; print add }'; }
after_intro '- Written straight into the file.' > "$tmp/CHANGELOG.md"
check "changelog-check fails on an entry above the newest version" fail bash -c "cd '$tmp' && bash '$CK'"
after_intro '### Added' > "$tmp/CHANGELOG.md"
check "changelog-check fails on a heading above the newest version" fail bash -c "cd '$tmp' && bash '$CK'"
printf '%s\n' "$SEED_CHANGELOG" | sed 's/^Intro\.$/Intro, now rewritten./' > "$tmp/CHANGELOG.md"
check "changelog-check lets the introduction change" pass bash -c "cd '$tmp' && bash '$CK'"
printf '%s\n' "$SEED_CHANGELOG" > "$tmp/CHANGELOG.md"
printf '%s\n' "$SEED_CHANGELOG" | sed 's#compare/v2000.1.1#compare/v2000.0.9#' > "$tmp/CHANGELOG.md"
check "changelog-check fails on a comparison that starts before the newest version" \
  fail bash -c "cd '$tmp' && bash '$CK'"
printf '%s\n' "$SEED_CHANGELOG" | sed '/^\[unreleased\]/d' > "$tmp/CHANGELOG.md"
check "changelog-check fails without the comparison" fail bash -c "cd '$tmp' && bash '$CK'"
printf '%s\n' "$SEED_CHANGELOG" > "$tmp/CHANGELOG.md"
touch "$tmp/frontend/src/content/releases/unreleased.md"
check "changelog-check fails on the old unreleased.md" fail bash -c "cd '$tmp' && bash '$CK'"
rm -rf "$tmp"
check "changelog-check passes on this repo" pass bash "$CK"

# A new version section is a release once merged, so only release/<tag> may
# bring one; HEAD_REF is what CI passes for a pull request.
tmp="$(mktemp -d)"
(
  cd "$tmp" && git init -q && git config user.email t@example.test && git config user.name test
  mkdir changelog.d && cp "$ROOT/changelog.d/README.md" changelog.d/
  printf '%s\n' "$SEED_CHANGELOG" > CHANGELOG.md
  git add -A && git commit -q -m seed && git tag v2000.1.1
  printf '%s\n' "$SEED_CHANGELOG" \
    | awk '/^## \[v2000\.1\.1\]$/ { print "## [v2000.2.2]"; print ""; print "- New."; print "" } { print }' \
    | sed 's#compare/v2000.1.1#compare/v2000.2.2#' > CHANGELOG.md
)
check "changelog-check refuses a new version section from an ordinary branch" \
  fail bash -c "cd '$tmp' && HEAD_REF=postvak-fix bash '$CK'"
git -C "$tmp" rev-parse HEAD > "$tmp/changelog.d/.release-base"
git -C "$tmp" add -A && git -C "$tmp" commit -q -m "Release v2000.2.2"
check "changelog-check accepts it from release/v2000.2.2" \
  pass bash -c "cd '$tmp' && HEAD_REF=release/v2000.2.2 bash '$CK'"
check "changelog-check leaves it alone outside a pull request" pass bash -c "cd '$tmp' && bash '$CK'"
# What CI checks out for a pull request: beta as it is now, merged with the branch.
(
  cd "$tmp" && git branch release && git reset -q --hard HEAD~1
  git commit -q --allow-empty -m "merged meanwhile" && git merge -q --no-ff -m "PR merge" release
)
check "changelog-check refuses a release PR that beta has moved past" \
  fail bash -c "cd '$tmp' && HEAD_REF=release/v2000.2.2 bash '$CK'"
rm -rf "$tmp"

exit $fail
