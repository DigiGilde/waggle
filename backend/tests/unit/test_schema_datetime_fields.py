"""Every datetime field on an API schema must be timezone-aware.

The guards that used to attach UTC to a naive value are gone, so a field typed
as a bare `datetime` lets a naive value through to code that assumes otherwise:
`outgoing_post_service._ensure_utc` converts it from the server's local zone,
and comparisons against an aware value raise TypeError. A new field arrives
with its own passing tests, so nothing else catches this.
"""

import importlib
import pkgutil
from datetime import datetime
from typing import Annotated, Any, get_args, get_origin

from pydantic import AwareDatetime, BaseModel

import waggle.schemas


def _leaf_types(annotation: Any) -> list[Any]:
    """Flatten a type annotation to the concrete types it is built from."""
    if get_origin(annotation) is Annotated:
        return _leaf_types(get_args(annotation)[0])
    args = get_args(annotation)
    if args:
        return [leaf for arg in args for leaf in _leaf_types(arg)]
    return [annotation]


def _schema_models() -> list[type[BaseModel]]:
    models: dict[str, type[BaseModel]] = {}
    for mod_info in pkgutil.walk_packages(
        waggle.schemas.__path__, prefix=f"{waggle.schemas.__name__}."
    ):
        module = importlib.import_module(mod_info.name)
        for obj in vars(module).values():
            if isinstance(obj, type) and issubclass(obj, BaseModel) and obj is not BaseModel:
                models[f"{obj.__module__}.{obj.__qualname__}"] = obj
    return list(models.values())


def test_every_schema_datetime_field_is_aware() -> None:
    models = _schema_models()
    assert models, "no schema models discovered - the walk is broken, not the schemas"

    offenders = []
    for model in models:
        for name, field in model.model_fields.items():
            leaves = _leaf_types(field.annotation)
            if datetime in leaves and AwareDatetime not in leaves:
                offenders.append(f"{model.__module__}.{model.__qualname__}.{name}")

    assert not offenders, (
        "bare datetime on a schema field; use UtcDatetime from waggle.schemas._types: "
        + ", ".join(sorted(offenders))
    )


def test_walk_sees_a_field_that_is_known_to_be_aware() -> None:
    """Self-test: the walk above only reassures if it can see a datetime field."""
    from waggle.schemas.card import CardPatch

    leaves = _leaf_types(CardPatch.model_fields["bubble_up_at"].annotation)
    assert AwareDatetime in leaves
    assert datetime not in leaves
