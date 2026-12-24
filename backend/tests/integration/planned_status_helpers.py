"""An in-memory Mattermost for the planned-status tests."""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from datetime import UTC, datetime

import httpx

from waggle.crypto import encrypt_token
from waggle.integrations.mattermost import MMCustomStatus
from waggle.models import ConnectedAccount


class FakeMattermost:
    """`errors` are raised by the next calls, one each."""

    def __init__(self) -> None:
        self.status: MMCustomStatus | None = None
        self.set_calls: list[MMCustomStatus] = []
        self.errors: list[Exception] = []
        # So many sets get through while their answer does not.
        self.lose_answers = 0
        self.before_set: Callable[[], Awaitable[None]] | None = None

    def _maybe_raise(self) -> None:
        if self.errors:
            raise self.errors.pop(0)

    async def get_custom_status(self) -> MMCustomStatus | None:
        self._maybe_raise()
        return self.status

    async def set_custom_status(self, emoji: str, text: str) -> None:
        status = MMCustomStatus(emoji, text)
        self.set_calls.append(status)
        if self.before_set is not None:
            await self.before_set()
        if self.lose_answers:
            self.lose_answers -= 1
            self.status = status
            raise httpx.ReadTimeout("no answer")
        self._maybe_raise()
        self.status = status

    async def clear_custom_status(self) -> None:
        self._maybe_raise()
        self.status = None


def install(monkeypatch, fake: FakeMattermost) -> None:
    import waggle.services.scheduled_runner as runner

    monkeypatch.setattr(runner, "MattermostClient", lambda *_a, **_kw: fake)


async def add_account(session, user_id, base_url="https://chat.example.com", **over):
    from waggle.config import get_settings

    account = ConnectedAccount(
        user_id=user_id,
        provider="mattermost",
        base_url=base_url,
        token_encrypted=encrypt_token("tok", get_settings().secret_key.get_secret_value()),
        status="ok",
        **over,
    )
    session.add(account)
    await session.commit()
    return account


def at(minute: int, hour: int = 12, year: int = 2030) -> datetime:
    return datetime(year, 6, 1, hour, minute, tzinfo=UTC)
