#!/usr/bin/env python3
"""Open or update the issue that tracks a failed nightly security scan.

The fixed title below is the dedupe key: one open issue, a comment per further
failure.
"""

import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request

TITLE = "Nightly security scan is failing"
PAGE_LIMIT = 100
MAX_PAGES = 10


def api(path: str, payload: dict | None = None) -> object:
    base = os.environ["GITHUB_API_URL"].rstrip("/")
    repo = os.environ["GITHUB_REPOSITORY"]
    request = urllib.request.Request(
        f"{base}/repos/{repo}/{path}",
        data=json.dumps(payload).encode() if payload is not None else None,
        method="POST" if payload is not None else "GET",
        headers={
            "Authorization": f"Bearer {os.environ['GITHUB_TOKEN']}",
            "Content-Type": "application/json",
            "Accept": "application/vnd.github+json",
        },
    )
    with urllib.request.urlopen(request, timeout=30) as response:
        return json.loads(response.read() or b"null")


def find_open_issue() -> int | None:
    """Exact title match over the open issues, not the search API.

    Search also matches bodies and comments, which would find this issue's own
    wording quoted somewhere else. The list holds pull requests too.
    """
    for page in range(1, MAX_PAGES + 1):
        query = urllib.parse.urlencode(
            {"state": "open", "per_page": PAGE_LIMIT, "page": page}
        )
        issues = api(f"issues?{query}")
        if not issues:
            return None
        for issue in issues:
            if issue["title"] == TITLE and "pull_request" not in issue:
                return issue["number"]
        if len(issues) < PAGE_LIMIT:
            return None
    return None


def main() -> int:
    results = os.environ.get("RESULTS", "").split()
    failed = [r.split("=", 1)[0] for r in results if r.endswith("=failure")]
    server = os.environ["GITHUB_SERVER_URL"].rstrip("/")
    repo = os.environ["GITHUB_REPOSITORY"]
    image_note = (
        "`trivy-image` scans the images of the newest release, which do not "
        "change after it ships: a finding there clears with a new release, "
        "which rebuilds them with upgraded packages.\n\n"
        if "trivy-image" in failed
        else ""
    )
    converter_note = (
        "`converter-image` scans `waggle-converter:production`, the image the "
        "last run of the `converter` workflow deployed, which no release "
        "rebuilds: a finding there clears once the Gotenberg update that fixes "
        "it is merged and deployed with a run of the `converter` workflow.\n\n"
        if "converter-image" in failed
        else ""
    )
    body = (
        f"The scheduled security scan failed: {', '.join(failed) or 'see the run'}.\n\n"
        f"A cron run posts no commit status, so this issue is the only signal. "
        f"Most often it is a new advisory against a dependency that nothing in "
        f"the repo moved; `pip-audit` also covers the dev group, where the fix "
        f"is usually `uv lock --upgrade-package <name>`.\n\n"
        f"{image_note}"
        f"{converter_note}"
        f"Runs: {server}/{repo}/actions\n\n"
        f"Close this issue once the scan is green again."
    )

    existing = find_open_issue()
    if existing is None:
        api("issues", {"title": TITLE, "body": body})
        print(f"opened an issue: {TITLE}")
    else:
        api(f"issues/{existing}/comments", {"body": body})
        print(f"commented on issue #{existing}")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except urllib.error.HTTPError as error:
        print(
            f"GitHub API {error.code}: {error.read().decode()[:500]}", file=sys.stderr
        )
        sys.exit(1)
