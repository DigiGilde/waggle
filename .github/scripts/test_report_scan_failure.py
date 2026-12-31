import contextlib
import io
import json
import os
import runpy
import sys
import unittest
import urllib.error
import urllib.parse
from pathlib import Path
from unittest import mock

SCRIPT_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(SCRIPT_DIR))
import report_scan_failure as mod

BASE = "https://github.example/"
REPO = "owner/waggle"
API = f"https://api.github.example/repos/{REPO}"
ENV = {
    "GITHUB_SERVER_URL": BASE,
    "GITHUB_API_URL": "https://api.github.example/",
    "GITHUB_REPOSITORY": REPO,
    "GITHUB_TOKEN": "s3cret",
    "RESULTS": "pip-audit=failure bandit=success npm-audit=failure",
}


class FakeResponse:
    def __init__(self, data):
        self._raw = json.dumps(data).encode()

    def read(self):
        return self._raw

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


class FakeApi:
    """Records every request; GETs are answered by `pages(page_number)`."""

    def __init__(self, pages=lambda page: []):
        self.pages = pages
        self.calls = []

    def __call__(self, request, timeout=None):
        payload = json.loads(request.data) if request.data else None
        self.calls.append(
            {
                "method": request.get_method(),
                "url": request.full_url,
                "payload": payload,
                "auth": request.get_header("Authorization"),
            }
        )
        if request.get_method() == "GET":
            query = urllib.parse.parse_qs(urllib.parse.urlsplit(request.full_url).query)
            return FakeResponse(self.pages(int(query["page"][0])))
        return FakeResponse({})

    def gets(self):
        return [c for c in self.calls if c["method"] == "GET"]

    def posts(self):
        return [c for c in self.calls if c["method"] == "POST"]


def issue(number, title="other"):
    return {"number": number, "title": title}


def full_page(start=1):
    return [issue(start + i) for i in range(mod.PAGE_LIMIT)]


class ReportScanFailureTest(unittest.TestCase):
    def run_main(self, fake, **env):
        with (
            mock.patch.dict(os.environ, {**ENV, **env}),
            mock.patch("urllib.request.urlopen", fake),
            contextlib.redirect_stdout(io.StringIO()),
        ):
            return mod.main()

    def test_opens_issue_naming_failed_jobs(self):
        fake = FakeApi()
        self.assertEqual(self.run_main(fake), 0)
        (post,) = fake.posts()
        self.assertEqual(post["url"], f"{API}/issues")
        self.assertEqual(post["payload"]["title"], mod.TITLE)
        self.assertIn("pip-audit, npm-audit", post["payload"]["body"])
        self.assertNotIn("bandit", post["payload"]["body"])
        self.assertIn(
            f"https://github.example/{REPO}/actions", post["payload"]["body"]
        )
        self.assertEqual(post["auth"], "Bearer s3cret")

    def test_body_says_see_the_run_without_failures(self):
        fake = FakeApi()
        self.run_main(fake, RESULTS="pip-audit=success bandit=cancelled")
        self.assertIn("see the run", fake.posts()[0]["payload"]["body"])

    def test_trivy_image_failure_says_a_new_release_clears_it(self):
        fake = FakeApi()
        self.run_main(fake, RESULTS="pip-audit=success trivy-image=failure")
        self.assertIn("clears with a new release", fake.posts()[0]["payload"]["body"])

    def test_dependency_only_failure_does_not_mention_a_new_release(self):
        fake = FakeApi()
        self.run_main(fake)
        self.assertNotIn("new release", fake.posts()[0]["payload"]["body"])

    def test_converter_image_failure_names_the_converter_workflow(self):
        fake = FakeApi()
        self.run_main(fake, RESULTS="pip-audit=success converter-image=failure")
        body = fake.posts()[0]["payload"]["body"]
        self.assertIn("run of the `converter` workflow", body)
        self.assertIn("`waggle-converter:production`", body)
        self.assertNotIn(":latest", body)
        self.assertNotIn("new release", body)

    def test_passed_or_skipped_converter_image_adds_no_converter_note(self):
        for result in ("success", "skipped"):
            with self.subTest(result=result):
                fake = FakeApi()
                results = f"pip-audit=failure converter-image={result}"
                self.run_main(fake, RESULTS=results)
                body = fake.posts()[0]["payload"]["body"]
                self.assertNotIn("`converter` workflow", body)

    def test_comments_on_existing_open_issue(self):
        fake = FakeApi(lambda page: [issue(3), issue(7, mod.TITLE)])
        self.run_main(fake)
        (post,) = fake.posts()
        self.assertEqual(post["url"], f"{API}/issues/7/comments")
        self.assertIn("pip-audit, npm-audit", post["payload"]["body"])

    def test_title_only_in_another_issue_body_does_not_count(self):
        other = {"number": 9, "title": "Unrelated", "body": mod.TITLE}
        fake = FakeApi(lambda page: [other])
        self.run_main(fake)
        (post,) = fake.posts()
        self.assertEqual(post["url"], f"{API}/issues")
        (get,) = fake.gets()
        query = urllib.parse.parse_qs(urllib.parse.urlsplit(get["url"]).query)
        self.assertEqual(query["state"], ["open"])
        self.assertEqual(query["per_page"], [str(mod.PAGE_LIMIT)])
        self.assertNotIn("q", query)

    def test_pull_request_with_the_title_does_not_count(self):
        pull = {**issue(8, mod.TITLE), "pull_request": {}}
        fake = FakeApi(lambda page: [pull])
        self.run_main(fake)
        (post,) = fake.posts()
        self.assertEqual(post["url"], f"{API}/issues")

    def test_finds_match_on_second_page(self):
        fake = FakeApi(
            lambda page: full_page() if page == 1 else [issue(99, mod.TITLE)]
        )
        self.run_main(fake)
        pages = [
            urllib.parse.parse_qs(urllib.parse.urlsplit(g["url"]).query)["page"]
            for g in fake.gets()
        ]
        self.assertEqual(pages, [["1"], ["2"]])
        (post,) = fake.posts()
        self.assertEqual(post["url"], f"{API}/issues/99/comments")

    def test_stops_after_max_pages_then_opens_issue(self):
        fake = FakeApi(lambda page: full_page(page * 1000))
        self.run_main(fake)
        self.assertEqual(len(fake.gets()), mod.MAX_PAGES)
        (post,) = fake.posts()
        self.assertEqual(post["url"], f"{API}/issues")

    def test_short_page_without_match_stops_search(self):
        fake = FakeApi(lambda page: [issue(1), issue(2)])
        self.run_main(fake)
        self.assertEqual(len(fake.gets()), 1)
        self.assertEqual(len(fake.posts()), 1)

    def run_as_main(self, fake):
        err = io.StringIO()
        with (
            mock.patch.dict(os.environ, ENV),
            mock.patch("urllib.request.urlopen", fake),
            contextlib.redirect_stderr(err),
            contextlib.redirect_stdout(io.StringIO()),
            self.assertRaises(SystemExit) as raised,
        ):
            runpy.run_path(
                str(SCRIPT_DIR / "report_scan_failure.py"), run_name="__main__"
            )
        return raised.exception.code, err.getvalue()

    def test_http_error_exits_1_with_status_and_body_on_stderr(self):
        def boom(request, timeout=None):
            raise urllib.error.HTTPError(
                request.full_url, 500, "boom", {}, io.BytesIO(b"server exploded")
            )

        code, stderr = self.run_as_main(boom)
        self.assertEqual(code, 1)
        self.assertIn("500", stderr)
        self.assertIn("server exploded", stderr)

    def test_success_through_runpy_exits_0(self):
        code, stderr = self.run_as_main(FakeApi())
        self.assertEqual(code, 0)
        self.assertEqual(stderr, "")


if __name__ == "__main__":
    unittest.main()
