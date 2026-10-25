#!/usr/bin/env bash
# Offline tests for refresh-release-sha.sh. Exit 0 if all pass, 1 otherwise.
# A fake curl on PATH serves fixture checksum files; the script runs in a
# throwaway copy of the repo layout, since it cds to the repo root itself.
set -uo pipefail
cd "$(dirname "$0")/../.." || exit 1

fail=0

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

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

pristine="$work/pristine"
mkdir -p "$pristine"
cp .forgejo/workflows/ci.yml .forgejo/workflows/security-scan.yaml "$pristine/"

# The fake curl maps a github.com URL to $FIXTURES/<path>, and fails like
# `curl -f` when there is no such fixture. wget always fails, so the script's
# fallback cannot reach the network.
bin="$work/bin"
mkdir -p "$bin"
cat > "$bin/curl" <<'EOF'
#!/usr/bin/env bash
url="${*: -1}"
f="$FIXTURES/${url#https://github.com/}"
[[ -f "$f" ]] || exit 22
cat "$f"
EOF
printf '#!/usr/bin/env bash\nexit 1\n' > "$bin/wget"
chmod +x "$bin/curl" "$bin/wget"

export FIXTURES="$work/fixtures"
uv_sha="$(printf 'a%.0s' {1..64})"
trivy_sha="$(printf 'b%.0s' {1..64})"
mkdir -p "$FIXTURES/astral-sh/uv/releases/download/0.99.0" \
  "$FIXTURES/astral-sh/uv/releases/download/0.99.1" \
  "$FIXTURES/aquasecurity/trivy/releases/download/v0.99.0"
printf '%s  uv-x86_64-unknown-linux-gnu.tar.gz\n' "$uv_sha" \
  > "$FIXTURES/astral-sh/uv/releases/download/0.99.0/uv-x86_64-unknown-linux-gnu.tar.gz.sha256"
printf 'not-a-sha  uv-x86_64-unknown-linux-gnu.tar.gz\n' \
  > "$FIXTURES/astral-sh/uv/releases/download/0.99.1/uv-x86_64-unknown-linux-gnu.tar.gz.sha256"
# The wanted line sits between near-misses: another arch, a .deb, a prefix match.
{
  printf '%s  trivy_0.99.0_Linux-ARM64.tar.gz\n' "$(printf 'c%.0s' {1..64})"
  printf '%s  trivy_0.99.0_Linux-64bit.deb\n' "$(printf 'd%.0s' {1..64})"
  printf '%s  trivy_0.99.0_Linux-64bit.tar.gz\n' "$trivy_sha"
  printf '%s  trivy_0.99.0_Linux-64bit.tar.gz.pem\n' "$(printf 'e%.0s' {1..64})"
} > "$FIXTURES/aquasecurity/trivy/releases/download/v0.99.0/trivy_0.99.0_checksums.txt"
mkdir -p "$FIXTURES/aquasecurity/trivy/releases/download/v0.98.0"
printf '%s  trivy_0.98.0_Linux-ARM64.tar.gz\n' "$trivy_sha" \
  > "$FIXTURES/aquasecurity/trivy/releases/download/v0.98.0/trivy_0.98.0_checksums.txt"

tree="$work/tree"

# Fresh throwaway tree with the real workflow files and the script under test.
reset_tree() {
  rm -rf "$tree"
  mkdir -p "$tree/.forgejo/workflows" "$tree/.forgejo/scripts"
  cp "$pristine/ci.yml" "$pristine/security-scan.yaml" "$tree/.forgejo/workflows/"
  cp .forgejo/scripts/refresh-release-sha.sh "$tree/.forgejo/scripts/"
}

# Run from / so a script that stops cd-ing to its repo root fails the checks.
run() { (cd / && PATH="$bin:$PATH" bash "$tree/.forgejo/scripts/refresh-release-sha.sh" "$@"); }

# The pristine file with only the <var> line's sha replaced.
expected() {
  sed -E "s|^([[:space:]]*$2: )[0-9a-f]{64}|\1$3|" "$pristine/$1"
}

untouched() {
  cmp -s "$pristine/ci.yml" "$tree/.forgejo/workflows/ci.yml" &&
    cmp -s "$pristine/security-scan.yaml" "$tree/.forgejo/workflows/security-scan.yaml"
}

check "the real ci.yml carries a UV_SHA256 pin" \
  pass grep -Eq '^[[:space:]]*UV_SHA256: [0-9a-f]{64}$' "$pristine/ci.yml"
check "the real security-scan.yaml carries a TRIVY_BIN_SHA256 pin" \
  pass grep -Eq '^[[:space:]]*TRIVY_BIN_SHA256: [0-9a-f]{64}$' "$pristine/security-scan.yaml"

reset_tree
check "a uv bump exits 0" pass run astral-sh/uv 0.99.0
check "a uv bump pins the new sha" pass grep -q "UV_SHA256: $uv_sha" "$tree/.forgejo/workflows/ci.yml"
check "a uv bump writes the new sha and changes nothing else in ci.yml" \
  pass cmp -s <(expected ci.yml UV_SHA256 "$uv_sha") "$tree/.forgejo/workflows/ci.yml"
check "a uv bump leaves security-scan.yaml alone" \
  pass cmp -s "$pristine/security-scan.yaml" "$tree/.forgejo/workflows/security-scan.yaml"
cp "$tree/.forgejo/workflows/ci.yml" "$work/after-first-run"
check "a second run exits 0" pass run astral-sh/uv 0.99.0
check "a second run is a no-op" pass cmp -s "$work/after-first-run" "$tree/.forgejo/workflows/ci.yml"

reset_tree
check "a trivy bump exits 0" pass run aquasecurity/trivy 0.99.0
check "a trivy bump pins the new sha" \
  pass grep -q "TRIVY_BIN_SHA256: $trivy_sha" "$tree/.forgejo/workflows/security-scan.yaml"
check "a trivy bump writes the Linux-64bit tarball's sha and nothing else" \
  pass cmp -s <(expected security-scan.yaml TRIVY_BIN_SHA256 "$trivy_sha") \
  "$tree/.forgejo/workflows/security-scan.yaml"
check "a trivy bump leaves ci.yml alone" \
  pass cmp -s "$pristine/ci.yml" "$tree/.forgejo/workflows/ci.yml"

reset_tree
check "an unknown dependency exits 0"      pass run renovate/renovate 1.2.3
check "an unknown dependency changes nothing" pass untouched
check "a failed fetch exits 0"             pass run astral-sh/uv 0.98.0
check "a failed fetch changes nothing"     pass untouched
check "a trivy version without its line exits 0" pass run aquasecurity/trivy 0.98.0
check "a trivy version without its line changes nothing" pass untouched
check "a malformed sha exits 0"            pass run astral-sh/uv 0.99.1
check "a malformed sha changes nothing"    pass untouched
check "missing arguments exit 0"           pass run
check "missing arguments change nothing"   pass untouched

exit $fail
