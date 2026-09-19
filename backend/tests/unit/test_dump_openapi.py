"""Tests for devtools.dump_openapi: sorted rendering and output targets."""

import json
import os

from devtools import dump_openapi
from waggle.config import get_settings


def test_render_sorts_keys_and_ends_with_a_newline():
    text = dump_openapi.render({"b": 1, "a": {"d": 2, "c": 3}})

    assert text.endswith("\n")
    assert text.index('"a"') < text.index('"b"')
    assert text.index('"c"') < text.index('"d"')


def test_main_writes_to_the_given_path(tmp_path, monkeypatch):
    monkeypatch.setattr(dump_openapi, "build_document", lambda: {"openapi": "3.1.0"})
    target = tmp_path / "nested" / "openapi.json"

    assert dump_openapi.main([str(target)]) == 0
    assert json.loads(target.read_text()) == {"openapi": "3.1.0"}


def test_main_writes_to_stdout_without_a_path(capsys, monkeypatch):
    monkeypatch.setattr(dump_openapi, "build_document", lambda: {"openapi": "3.1.0"})

    assert dump_openapi.main([]) == 0
    assert json.loads(capsys.readouterr().out) == {"openapi": "3.1.0"}


def test_build_document_returns_the_app_schema(monkeypatch):
    # setenv on the same keys build_document writes, so monkeypatch's teardown
    # restores them; the cached Settings would otherwise keep the dummy values.
    # The dev-auth flag is set to the OPPOSITE of the pin on purpose: mirroring
    # every value would let build_document stop applying _ENV at all and still
    # produce the document this asserts on.
    for key, value in dump_openapi._ENV.items():
        monkeypatch.setenv(key, value)
    monkeypatch.setenv("WAGGLE_DEV_SYNTHETIC_AUTH", "0")
    get_settings.cache_clear()

    document = dump_openapi.build_document()
    get_settings.cache_clear()

    assert document["openapi"].startswith("3.")
    assert "/api/cards" in document["paths"]
    # The pin won over the caller's value. Not observable in the document itself:
    # every route the dev-auth flag mounts is now out of the schema, /api/config
    # included, so the environment build_document ran under is what is left to
    # assert on.
    assert os.environ["WAGGLE_DEV_SYNTHETIC_AUTH"] == "1"


def test_the_request_meta_probe_stays_out_of_the_document(monkeypatch):
    """The generated frontend types must not depend on a developer's `.env`.

    The probe is a normal env var, unlike the dev flags, so an environment that
    switches it on would otherwise add an operation here that no client calls.
    """
    for key, value in dump_openapi._ENV.items():
        monkeypatch.setenv(key, value)
    monkeypatch.setenv("WAGGLE_REQUEST_META_PROBE", "1")
    get_settings.cache_clear()

    document = dump_openapi.build_document()
    get_settings.cache_clear()

    assert "/api/diagnostics/request-meta" not in document["paths"]
