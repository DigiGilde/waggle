#!/usr/bin/env bash
# Offline tests for scan-release-images.sh. Exit 0 if all pass, 1 otherwise.
# Fake wget (the GitHub API), curl and trivy sit on PATH; the script runs under
# sh, the way the trivy image runs it. SCRIPT_UNDER_TEST and TEST_SH aim the run
# at another script or shell (dash, busybox).
set -uo pipefail
cd "$(dirname "$0")/../.." || exit 1

script="${SCRIPT_UNDER_TEST:-.github/scripts/scan-release-images.sh}"
script="$(cd "$(dirname "$script")" && pwd)/$(basename "$script")"
shell="$(command -v "${TEST_SH:-sh}")"
echo "running $script under $shell"

fail=0
rc=n/a
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
: > "$work/out"

bin="$work/bin"
mkdir -p "$bin"

# Like busybox wget: prints the body, exits 1 on an HTTP error or no network.
cat > "$bin/wget" <<'EOF'
#!/usr/bin/env bash
echo "$*" >> "$FAKE_LOG_DIR/wget.log"
if [[ -n "${FAKE_API_DOWN:-}" ]]; then
  echo "wget: server returned error: HTTP/1.1 503 Service Unavailable" >&2
  exit 1
fi
printf '%s\n' "$FAKE_API_BODY"
EOF

# The trivy image has no curl: a script that reaches for it works here only.
cat > "$bin/curl" <<'EOF'
#!/usr/bin/env bash
echo "$*" >> "$FAKE_LOG_DIR/curl.log"
echo "curl: not found" >&2
exit 127
EOF

# Fails for every image whose ref contains one of the words in FAKE_TRIVY_FAIL.
cat > "$bin/trivy" <<'EOF'
#!/usr/bin/env bash
echo "$*" >> "$FAKE_LOG_DIR/trivy.log"
ref="${*: -1}"
echo "$ref" >> "$FAKE_LOG_DIR/refs.log"
for bad in ${FAKE_TRIVY_FAIL:-}; do
  if [[ "$ref" == *"$bad"* ]]; then
    echo "fake trivy: HIGH finding"
    exit 1
  fi
done
echo "fake trivy: clean"
EOF
chmod +x "$bin/wget" "$bin/curl" "$bin/trivy"

release_json='{"id":7,"tag_name":"v2026.11.1","name":"v2026.11.1","body":"notes","draft":false,"prerelease":false}'
base_env=(
  PATH="$bin:$PATH"
  HOME="$work"
  FAKE_LOG_DIR="$work"
  FAKE_API_BODY="$release_json"
  GITHUB_API_URL=https://api.github.example
  GITHUB_REPOSITORY=acme/waggle
  GHCR_NAMESPACE=acme
)

reset_logs() { : > "$work/wget.log"; : > "$work/curl.log"; : > "$work/trivy.log"; : > "$work/refs.log"; }

# scan [NAME=value ...]: run the script in a clean environment, base_env plus
# these overrides (a later assignment wins). Sets rc; the output lands in $work/out.
scan() {
  reset_logs
  (cd "$work" && env -i "${base_env[@]}" "$@" "$shell" "$script") > "$work/out" 2>&1
  rc=$?
}

# scan_without NAME: the same, with NAME left out of the environment.
scan_without() {
  local kept=() e
  for e in "${base_env[@]}"; do
    [[ "$e" == "$1="* ]] || kept+=("$e")
  done
  reset_logs
  (cd "$work" && env -i "${kept[@]}" "$shell" "$script") > "$work/out" 2>&1
  rc=$?
}

check() {
  local desc="$1"; shift
  if "$@"; then
    echo "ok   - $desc"
  else
    echo "FAIL - $desc (exit $rc)"
    sed 's/^/       | /' "$work/out"
    fail=1
  fi
}

exits_0() { [[ $rc -eq 0 ]]; }
exits_nonzero() { [[ $rc -ne 0 ]]; }
says() { grep -Eq -- "$1" "$work/out"; }
stays_silent_on() { ! says "$1"; }
scanned() { grep -Fxq -- "$1" "$work/refs.log"; }
scan_count() { [[ "$(wc -l < "$work/refs.log" | tr -d '[:space:]')" == "$1" ]]; }
trivy_never_ran() { [[ ! -s "$work/trivy.log" ]]; }
wget_never_ran() { [[ ! -s "$work/wget.log" ]]; }
curl_never_ran() { [[ ! -s "$work/curl.log" ]]; }
wget_asked_for() { grep -Fq -- "$1" "$work/wget.log"; }

# Every trivy call carries each of the given flag texts.
every_call_has() {
  local text line
  [[ -s "$work/trivy.log" ]] || return 1
  for text in "$@"; do
    while IFS= read -r line; do
      [[ " $line " == *" $text "* ]] || return 1
    done < "$work/trivy.log"
  done
}
no_call_has() {
  local line
  [[ -s "$work/trivy.log" ]] || return 1
  while IFS= read -r line; do
    [[ " $line " != *" $1 "* ]] || return 1
  done < "$work/trivy.log"
}

check "the script exists" test -f "$script"

echo "# both images clean"
scan
check "exits 0" exits_0
check "scans the backend image of the release, v stripped" scanned ghcr.io/acme/waggle-backend:2026.11.1
check "scans the frontend image of the release, v stripped" scanned ghcr.io/acme/waggle-frontend:2026.11.1
check "scans nothing else" scan_count 2
check "prints the backend ref it scanned" says 'ghcr.io/acme/waggle-backend:2026.11.1'
check "prints the frontend ref it scanned" says 'ghcr.io/acme/waggle-frontend:2026.11.1'
check "asks the latest-release endpoint of this repository" \
  wget_asked_for https://api.github.example/repos/acme/waggle/releases/latest
check "never reaches for curl" curl_never_ran
check "uses the build gate with the remote source and the pre-downloaded DB" \
  every_call_has image "--image-src remote" --skip-db-update --no-progress \
  "--severity HIGH,CRITICAL" "--exit-code 1" --ignore-unfixed
check "leaves the scanners at their default, as the build gate does" no_call_has --scanners

echo "# one image red"
scan FAKE_TRIVY_FAIL=waggle-backend
check "backend red: exits non-zero" exits_nonzero
check "backend red: the frontend is still scanned" scanned ghcr.io/acme/waggle-frontend:2026.11.1
check "backend red: both images were scanned" scan_count 2
check "backend red: names the failing image" says 'FAIL.*ghcr.io/acme/waggle-backend:2026.11.1'
check "backend red: does not blame the clean one" stays_silent_on 'FAIL.*waggle-frontend'

scan FAKE_TRIVY_FAIL=waggle-frontend
check "frontend red: exits non-zero" exits_nonzero
check "frontend red: the backend was scanned too" scanned ghcr.io/acme/waggle-backend:2026.11.1
check "frontend red: both images were scanned" scan_count 2
check "frontend red: names the failing image" says 'FAIL.*ghcr.io/acme/waggle-frontend:2026.11.1'

scan "FAKE_TRIVY_FAIL=waggle-backend waggle-frontend"
check "both red: exits non-zero" exits_nonzero
check "both red: both images were scanned" scan_count 2

echo "# the release cannot be resolved"
scan FAKE_API_DOWN=1
check "API unreachable: exits non-zero" exits_nonzero
check "API unreachable: says so" says 'cannot fetch the latest release'
check "API unreachable: trivy never runs" trivy_never_ran
check "API unreachable: does not fall back to curl" curl_never_ran

scan 'FAKE_API_BODY=<html>502 Bad Gateway</html>'
check "no tag_name in the answer: exits non-zero" exits_nonzero
check "no tag_name in the answer: says so" says 'no tag_name'
check "no tag_name in the answer: trivy never runs" trivy_never_ran

scan FAKE_API_BODY=
check "empty answer: exits non-zero" exits_nonzero
check "empty answer: says so" says 'no tag_name'
check "empty answer: trivy never runs" trivy_never_ran

echo "# malformed tags"
for bad in latest 2026.11.1 v2026.11 v26.11.1 v2026.111.1 v2026.11.1.2.3 v2026.11.1-rc1 \
  V2026.11.1 'v2026.11.1 ' 'v2026.11.1;id' 'v2026.11.1\n' ''; do
  scan "FAKE_API_BODY={\"tag_name\":\"$bad\"}"
  check "tag '$bad' is refused" exits_nonzero
  check "tag '$bad' says why" says 'no tag_name|not a CalVer tag'
  check "tag '$bad' scans nothing" trivy_never_ran
done

echo "# well-formed tags"
for pair in v2026.11.1:2026.11.1 v2026.9.21.1:2026.9.21.1 v2026.10.30:2026.10.30 v2027.1.5:2027.1.5 v2026.12.31.12:2026.12.31.12; do
  scan "FAKE_API_BODY={\"tag_name\":\"${pair%%:*}\"}"
  check "${pair%%:*} scans :${pair##*:}" scanned "ghcr.io/acme/waggle-backend:${pair##*:}"
done

echo "# reading the answer"
scan 'FAKE_API_BODY={
  "id": 7,
  "tag_name": "v2026.11.2",
  "name": "v2026.11.2"
}'
check "pretty-printed JSON: exits 0" exits_0
check "pretty-printed JSON: scans the tag" scanned ghcr.io/acme/waggle-backend:2026.11.2

scan 'FAKE_API_BODY={"id":7,"tag_name":"v2026.11.3","body":"quotes \"tag_name\": \"v1999.1.1\" in the notes"}'
check "tag_name quoted in the release notes: exits 0" exits_0
check "tag_name quoted in the release notes: scans the real tag" scanned ghcr.io/acme/waggle-backend:2026.11.3
check "tag_name quoted in the release notes: scans nothing else" scan_count 2

scan 'FAKE_API_BODY=[{"id":9,"tag_name":"v2026.11.4"},{"id":8,"tag_name":"v2026.10.30"}]'
check "several releases in the answer: scans the first" scanned ghcr.io/acme/waggle-backend:2026.11.4
check "several releases in the answer: scans no other" scan_count 2

echo "# namespace"
scan GHCR_NAMESPACE=RijksICTGilde
check "an uppercase namespace is lowercased: backend" scanned ghcr.io/rijksictgilde/waggle-backend:2026.11.1
check "an uppercase namespace is lowercased: frontend" scanned ghcr.io/rijksictgilde/waggle-frontend:2026.11.1

scan GHCR_NAMESPACE=
check "an empty namespace: exits non-zero" exits_nonzero
check "an empty namespace: says so" says 'GHCR_NAMESPACE'
check "an empty namespace: trivy never runs" trivy_never_ran

scan_without GHCR_NAMESPACE
check "no namespace at all: exits non-zero" exits_nonzero
check "no namespace at all: says so" says 'GHCR_NAMESPACE'
check "no namespace at all: trivy never runs" trivy_never_ran

echo "# the release from before the move to GitHub"
scan 'FAKE_API_BODY={"tag_name":"v2026.12.22"}'
check "v2026.12.22: scans the backend at robbertbos" scanned ghcr.io/robbertbos/waggle-backend:2026.12.22
check "v2026.12.22: scans the frontend at robbertbos" scanned ghcr.io/robbertbos/waggle-frontend:2026.12.22
check "v2026.12.22: scans nothing else" scan_count 2
for tag in v2026.12.22.1 v2026.12.31; do
  scan "FAKE_API_BODY={\"tag_name\":\"$tag\"}"
  check "$tag: back to the namespace" scanned "ghcr.io/acme/waggle-backend:${tag#v}"
done

echo "# GitHub context"
scan_without GITHUB_API_URL
check "no API URL: exits non-zero" exits_nonzero
check "no API URL: says so" says 'GITHUB_API_URL'
check "no API URL: asks nobody" wget_never_ran
check "no API URL: trivy never runs" trivy_never_ran

scan_without GITHUB_REPOSITORY
check "no repository: exits non-zero" exits_nonzero
check "no repository: says so" says 'GITHUB_REPOSITORY'
check "no repository: asks nobody" wget_never_ran
check "no repository: trivy never runs" trivy_never_ran

scan GITHUB_API_URL=
check "empty API URL: exits non-zero" exits_nonzero
check "empty API URL: says so" says 'GITHUB_API_URL'
check "empty API URL: asks nobody" wget_never_ran
check "empty API URL: trivy never runs" trivy_never_ran

scan GITHUB_REPOSITORY=
check "empty repository: exits non-zero" exits_nonzero
check "empty repository: says so" says 'GITHUB_REPOSITORY'
check "empty repository: asks nobody" wget_never_ran
check "empty repository: trivy never runs" trivy_never_ran

exit $fail
