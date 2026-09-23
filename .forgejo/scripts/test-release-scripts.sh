#!/usr/bin/env bash
# Lightweight tests for the release scripts. Exit 0 if all pass, 1 otherwise.
# Runnable from any directory: cd to repo root (two levels above this script).
set -uo pipefail
cd "$(dirname "$0")/../.." || exit 1

fail=0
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

V=.forgejo/scripts/validate-calver-tag.sh

check "validate accepts v2026.5.18"   pass bash "$V" v2026.5.18
check "validate accepts v2026.12.31"  pass bash "$V" v2026.12.31
check "validate accepts v2026.5.18.1" pass bash "$V" v2026.5.18.1
check "validate rejects v2026.5.18.x" fail bash "$V" v2026.5.18.x
check "validate rejects v2026.5.18."  fail bash "$V" v2026.5.18.
check "validate rejects 'foo'"        fail bash "$V" foo
check "validate rejects '2026.5.18'"  fail bash "$V" 2026.5.18
check "validate rejects empty input"  fail bash "$V"

C=.forgejo/scripts/changelog-section.sh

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

# Content assert: the v2026.5.18 section is non-empty and has no header line.
if "${CS[@]}" v2026.5.18 | command grep -q '[^[:space:]]'; then
  echo "ok   - v2026.5.18 section is non-empty"
else
  echo "FAIL - v2026.5.18 section is empty"; fail=1
fi
if "${CS[@]}" v2026.5.18 | command grep -q '^## '; then
  echo "FAIL - v2026.5.18 section contains a ##-header (not allowed)"; fail=1
else
  echo "ok   - v2026.5.18 section has no ##-header"
fi

# The LAST section (v2026.5.12) runs to EOF; the reference-link block at the
# bottom of CHANGELOG.md must NOT leak into the notes.
if "${CS[@]}" v2026.5.12 | command grep -qE '^\[[^]]+\]: '; then
  echo "FAIL - v2026.5.12 section contains reference-link lines (not allowed)"; fail=1
else
  echo "ok   - v2026.5.12 section has no reference-link lines"
fi

I=.forgejo/scripts/container-images-notes.sh
export FORGEJO_SERVER_URL=https://code.overheid.nl
export FORGEJO_REPOSITORY=robbertbos/waggle

check "images accepts v2026.6.16"            pass bash "$I" v2026.6.16
check "images fails on empty tag"            fail bash "$I"
check "images fails without server-url env"  fail env -u FORGEJO_SERVER_URL bash "$I" v2026.6.16

# Content: the ref-as-link form `[`<ref>`](<package-url>)`, per service - the
# backticked image ref (strips the leading v) linking to the encoded package URL.
img="$(bash "$I" v2026.6.16)"
for svc in backend frontend; do
  if command grep -qF "[\`code.overheid.nl/robbertbos/waggle/waggle-${svc}:2026.6.16\`](https://code.overheid.nl/robbertbos/-/packages/container/waggle%2Fwaggle-${svc}/2026.6.16)" <<<"$img"; then
    echo "ok   - images block has ref-as-link for ${svc}"
  else
    echo "FAIL - images block missing ref-as-link for ${svc}"; fail=1
  fi
done

P=.forgejo/scripts/assert-public-image.sh

# Offline assertions only; the happy path needs ghcr.io and would be flaky here.
check "public-image fails on no args"       fail bash "$P"
check "public-image rejects a non-ghcr ref" fail bash "$P" code.overheid.nl/o/r/waggle-backend:1.0
check "public-image rejects a ref w/o tag"  fail bash "$P" ghcr.io/owner/waggle-backend

# assert-newest-calver-tag.sh: tested in a throwaway repo with fabricated tags, so
# it doesn't depend on the CI checkout fetching tags. Newest of {v2026.1.5,
# v2026.6.16, v2026.6.16.1} is v2026.6.16.1.
N="$(pwd)/.forgejo/scripts/assert-newest-calver-tag.sh"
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
F="$(pwd)/.forgejo/scripts/changelog-frozen.sh"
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

# release-decide.sh: which route a push to main takes. Each case builds a
# throwaway repo with a fabricated tag and CHANGELOG.md; RELEASE_DATE pins today.
D="$(pwd)/.forgejo/scripts/release-decide.sh"
# decide_case <description> <expected stdout> <changelog body> <extra tags> [env...]
decide_case() {
  local desc="$1" want="$2" body="$3" extra_tags="$4"; shift 4
  local repo got
  repo="$(mktemp -d)"
  (
    cd "$repo"
    git init -q
    git config user.email t@example.test
    git config user.name test
    printf '%s\n' "$body" > CHANGELOG.md
    git add CHANGELOG.md
    git commit -q -m seed
    git tag v2000.1.1
    for t in $extra_tags; do git tag "$t"; done
  )
  got="$(cd "$repo" && env RELEASE_DATE=2000.2.2 "$@" bash "$D" 2>/dev/null)"
  if [[ "$got" == "$want" ]]; then
    echo "ok   - decide: $desc"
  else
    echo "FAIL - decide: $desc (expected '$want', got '$got')"; fail=1
  fi
  rm -rf "$repo"
}

TAIL=$'## [v2000.1.1]\n\n- Old.\n\n[Unreleased]: https://x.test/r/compare/v2000.1.1...main\n[v2000.1.1]: https://x.test/r/releases/tag/v2000.1.1'

decide_case "entries under Unreleased release as today's tag" "release v2000.2.2" \
  $'# Changelog\n\n## [Unreleased]\n\n### Postvak\n\n- New.\n\n'"$TAIL" ""
decide_case "a second release today gets .1" "release v2000.2.2.1" \
  $'# Changelog\n\n## [Unreleased]\n\n- New.\n\n'"$TAIL" v2000.2.2
decide_case "a third release today gets .2" "release v2000.2.2.2" \
  $'# Changelog\n\n## [Unreleased]\n\n- New.\n\n'"$TAIL" "v2000.2.2 v2000.2.2.1"
decide_case "a hold marker stages" "stage -" \
  $'# Changelog\n\n## [Unreleased]\n\n<!-- release: hold -->\n\n- New.\n\n'"$TAIL" ""
decide_case "a hold marker alone still stages" "stage -" \
  $'# Changelog\n\n## [Unreleased]\n\n<!-- release: hold -->\n\n'"$TAIL" ""
decide_case "a rolling-out note stages" "stage -" \
  $'# Changelog\n\n## [Unreleased]\n\n### Note when rolling out\n\n- Run X first.\n\n'"$TAIL" ""
decide_case "RELEASE_IGNORE_HOLD shows what a held push would release" "release v2000.2.2" \
  $'# Changelog\n\n## [Unreleased]\n\n<!-- release: hold -->\n\n- New.\n\n'"$TAIL" "" RELEASE_IGNORE_HOLD=1
decide_case "RELEASE_IGNORE_HOLD with only a hold marker shows nothing to release" "none -" \
  $'# Changelog\n\n## [Unreleased]\n\n<!-- release: hold -->\n\n'"$TAIL" "" RELEASE_IGNORE_HOLD=1
decide_case "empty Unreleased with a tagged top section does nothing" "none -" \
  $'# Changelog\n\n## [Unreleased]\n\n'"$TAIL" ""
decide_case "an untagged top section promoted by hand gets its tag" "tag v2000.1.5" \
  $'# Changelog\n\n## [Unreleased]\n\n## [v2000.1.5]\n\n- By hand.\n\n'"$TAIL" ""
decide_case "an untagged section older than the newest tag is never tagged" "none -" \
  $'# Changelog\n\n## [Unreleased]\n\n## [v2000.1.5]\n\n- By hand.\n\n'"$TAIL" v2000.1.9
decide_case "no Unreleased heading and an untagged top section gets its tag" "tag v2000.1.5" \
  $'# Changelog\n\n## [v2000.1.5]\n\n- By hand.\n\n'"$TAIL" ""
decide_case "no Unreleased heading and a tagged top section does nothing" "none -" \
  $'# Changelog\n\n'"$TAIL" ""
decide_case "a malformed top version heading fails instead of guessing" "" \
  $'# Changelog\n\n## [v2000.1]\n\n- By hand.\n\n'"$TAIL" ""
check "decide fails without a changelog" \
  fail env CHANGELOG_FILE=/nonexistent bash "$D"

# release-promote.sh: the file edits and the in-app notes rename, in a
# throwaway repo.
R="$(pwd)/.forgejo/scripts/release-promote.sh"
tmp="$(mktemp -d)"
(
  cd "$tmp"
  git init -q
  git config user.email t@example.test
  git config user.name test
  mkdir -p frontend/src/content/releases
  printf '#### Iets nieuws\n\nTekst.\n' > frontend/src/content/releases/unreleased.md
  printf '%s\n' "# Changelog" "" "## [Unreleased]" "" "- New." "" "$TAIL" > CHANGELOG.md
  git add -A
  git commit -q -m seed
  mkdir -p .forgejo/scripts
)
cp .forgejo/scripts/validate-calver-tag.sh "$C" "$R" "$tmp/.forgejo/scripts/"
check "promote succeeds" pass bash -c "cd '$tmp' && bash .forgejo/scripts/release-promote.sh v2000.2.2"
want=$'# Changelog\n\n## [Unreleased]\n\n## [v2000.2.2]\n\n- New.\n\n## [v2000.1.1]\n\n- Old.\n\n[Unreleased]: https://x.test/r/compare/v2000.2.2...main\n[v2000.2.2]: https://x.test/r/releases/tag/v2000.2.2\n[v2000.1.1]: https://x.test/r/releases/tag/v2000.1.1'
if [[ "$(cat "$tmp/CHANGELOG.md")" == "$want" ]]; then
  echo "ok   - promote writes the section, a fresh Unreleased and both links"
else
  echo "FAIL - promote wrote an unexpected CHANGELOG.md:"; diff <(printf '%s\n' "$want") "$tmp/CHANGELOG.md"; fail=1
fi
check "promote renames in-app notes that have content" \
  pass test -f "$tmp/frontend/src/content/releases/2000.2.2.md"
check "promote leaves no unreleased.md behind" \
  fail test -e "$tmp/frontend/src/content/releases/unreleased.md"
check "promote output is what changelog-section reads" \
  pass env "CHANGELOG_FILE=$tmp/CHANGELOG.md" bash "$C" v2000.2.2
check "promote refuses a tag it already has" \
  fail bash -c "cd '$tmp' && bash .forgejo/scripts/release-promote.sh v2000.2.2"
printf '%s\n' "# Changelog" "" "## [Unreleased]" "" "<!-- release: hold -->" "" "- Held." "" "$TAIL" > "$tmp/CHANGELOG.md"
held_err="$(cd "$tmp" && bash .forgejo/scripts/release-promote.sh v2000.2.3 2>&1 >/dev/null)"
if command grep -q 'on hold' <<<"$held_err"; then
  echo "ok   - promote refuses a held Unreleased"
else
  echo "FAIL - promote did not refuse a held Unreleased"; fail=1
fi
check "promote refuses a malformed tag" \
  fail bash -c "cd '$tmp' && bash .forgejo/scripts/release-promote.sh 2000.2.3"
rm -rf "$tmp"

tmp="$(mktemp -d)"
(
  cd "$tmp"
  git init -q
  git config user.email t@example.test
  git config user.name test
  mkdir -p frontend/src/content/releases .forgejo/scripts
  printf '\n  \n' > frontend/src/content/releases/unreleased.md
  printf '%s\n' "# Changelog" "" "## [Unreleased]" "" "- New." "" "$TAIL" > CHANGELOG.md
  git add -A
  git commit -q -m seed
)
cp .forgejo/scripts/validate-calver-tag.sh "$C" "$R" "$tmp/.forgejo/scripts/"
check "promote with empty in-app notes succeeds" \
  pass bash -c "cd '$tmp' && bash .forgejo/scripts/release-promote.sh v2000.2.2"
check "promote removes empty in-app notes instead of renaming them" \
  fail test -e "$tmp/frontend/src/content/releases/2000.2.2.md"
check "promote leaves no empty unreleased.md behind" \
  fail test -e "$tmp/frontend/src/content/releases/unreleased.md"
rm -rf "$tmp"

exit $fail
