"""What the reference promises: every operation grouped, and every one described.

A tag is a plain string on a router or a route, so a typo silently invents a
group with no description and one operation in it, and a handler without a
docstring silently ships an entry that says nothing but its own name. Neither
fails anything else in the suite.
"""

from tests.conftest import app_with_every_optional_router
from waggle.api.docs import OPENAPI_TAGS
from waggle.api.session_cookie import (
    SESSION_SCHEME_NAME,
    describe_session_cookie,
    session_cookie_scheme,
)
from waggle.config import get_settings


def _document() -> dict:
    return app_with_every_optional_router().openapi()


def _tags_in_use(document: dict) -> set[str]:
    return {
        tag
        for operations in document["paths"].values()
        for operation in operations.values()
        for tag in operation.get("tags", [])
    }


def test_every_tag_in_use_is_described():
    described = {tag["name"] for tag in OPENAPI_TAGS}
    assert _tags_in_use(_document()) <= described


def test_every_described_tag_is_used():
    described = {tag["name"] for tag in OPENAPI_TAGS}
    assert described <= _tags_in_use(_document())


def test_every_operation_carries_exactly_one_tag():
    # Two tags put the same operation in two groups, which reads as two
    # operations that happen to share a path.
    for path, operations in _document()["paths"].items():
        for method, operation in operations.items():
            assert len(operation.get("tags", [])) == 1, f"{method.upper()} {path}"


def test_tag_order_is_the_order_the_reference_shows():
    # ReDoc renders groups in the order of the document's tag list, so this
    # list is the reading order, not an alphabetical index.
    assert [tag["name"] for tag in _document()["tags"]] == [tag["name"] for tag in OPENAPI_TAGS]


def test_every_operation_has_a_description():
    # FastAPI takes the description from the handler's docstring. Forty of these
    # had none; a client author reading an entry that only restates the function
    # name has learned nothing.
    undescribed = [
        f"{method.upper()} {path}"
        for path, operations in _document()["paths"].items()
        for method, operation in operations.items()
        if not operation.get("description")
    ]
    assert undescribed == []


# Every operation that needs a session cookie, and the four that do not. The
# split is the point: a new endpoint that forgets `require_user` lands in the
# public bucket and fails here, and a genuinely public one has to be named.
PUBLIC_OPERATIONS = frozenset(
    {
        # The redirect out to the identity provider and the redirect back with
        # the code: both are how a cookie is obtained, so neither can need one.
        "GET /api/auth/login",
        "GET /api/auth/callback",
        # Server-to-server from Keycloak, authenticated by the signed
        # logout_token in the body rather than by a browser cookie.
        "POST /api/auth/backchannel-logout",
        # Drives the dev-login button; mounted only when synthetic auth is on.
        "GET /api/config",
    }
)


def _operations_by_security(document: dict) -> tuple[set[str], set[str]]:
    guarded, public = set(), set()
    for path, operations in document["paths"].items():
        for method, operation in operations.items():
            name = f"{method.upper()} {path}"
            (guarded if operation.get("security") else public).add(name)
    return guarded, public


def test_the_session_cookie_is_declared_as_a_security_scheme():
    scheme = _document()["components"]["securitySchemes"][SESSION_SCHEME_NAME]

    assert scheme["type"] == "apiKey"
    assert scheme["in"] == "cookie"
    assert scheme["name"] == "waggle_session"


def test_the_public_operations_are_exactly_the_ones_named_here():
    _, public = _operations_by_security(_document())

    assert public == PUBLIC_OPERATIONS


def test_every_other_operation_requires_the_session_cookie():
    document = _document()
    guarded, _ = _operations_by_security(document)

    assert guarded
    for path, operations in document["paths"].items():
        for method, operation in operations.items():
            if f"{method.upper()} {path}" in PUBLIC_OPERATIONS:
                continue
            assert operation["security"] == [{SESSION_SCHEME_NAME: []}], f"{method.upper()} {path}"


def test_the_scheme_names_the_cookie_the_environment_actually_sets():
    # The __Host- prefix is production-only, and the scheme has to follow it or
    # a generated client reads the wrong cookie name off the document.
    production = get_settings().model_copy(update={"environment": "production"})
    try:
        describe_session_cookie(production)
        assert session_cookie_scheme.model.name == "__Host-waggle_session"
    finally:
        describe_session_cookie(get_settings())
    assert session_cookie_scheme.model.name == "waggle_session"
