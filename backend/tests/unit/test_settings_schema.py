"""RetentionDays (schema) must not drift from RETENTION_DAYS (model)."""

from typing import get_args

from waggle.models.settings import RETENTION_DAYS
from waggle.schemas.settings import RetentionDays


def test_retention_days_matches_model_tuple() -> None:
    assert get_args(RetentionDays) == RETENTION_DAYS
