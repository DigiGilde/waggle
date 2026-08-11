"""What the reference promises: every operation grouped, and every one described.

A tag is a plain string on a router or a route, so a typo silently invents a
group with no description and one operation in it, and a handler without a
docstring silently ships an entry that says nothing but its own name. Neither
fails anything else in the suite.
"""

from waggle.api.docs import OPENAPI_TAGS
from waggle.main import create_app


def _document() -> dict:
    return create_app(enable_lifespan=False).openapi()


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
