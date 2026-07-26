"""Dev seed: wipe + reseed the synthetic dev-user's data.

Lives outside the `waggle` package on purpose: it is dev-only tooling and
must not ship in the production container image. Not imported by any app
code. Entry point: `python -m devtools.dev_seed` (see `just dev-seed`).
Refuses to run outside dev environments or against non-local databases.
"""

from __future__ import annotations

import os
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any
from urllib.parse import urlsplit

import typer
from sqlalchemy import delete
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.future import select

from waggle.config import DEV_SYNTHETIC_EMAIL, DEV_SYNTHETIC_OIDC_SUB, get_settings
from waggle.crypto import encrypt_token
from waggle.db import session_scope
from waggle.models import Card, ConnectedAccount, OutgoingPost, SyncLog, User
from waggle.models.base import new_uuid, utcnow
from waggle.models.outgoing_post import (
    STATE_CANCELLED,
    STATE_DRAFT,
    STATE_FAILED,
    STATE_SCHEDULED,
    STATE_SENDING,
    STATE_SENT,
)
from waggle.models.settings import SettingsRow


def _assert_safe_target(settings: Any) -> None:
    env = settings.environment
    flag = settings.dev_synthetic_auth
    db_url: str = settings.database_url

    if env == "production":
        typer.echo(
            "dev-seed refused: environment=production. Only development or test with"
            " WAGGLE_DEV_SYNTHETIC_AUTH=1 allowed.",
            err=True,
        )
        raise typer.Exit(code=1)

    if not (env == "development" or flag is True):
        typer.echo(
            "dev-seed refused: environment must be 'development' or"
            " WAGGLE_DEV_SYNTHETIC_AUTH=1 must be set.",
            err=True,
        )
        raise typer.Exit(code=1)

    if "production" in db_url:
        typer.echo(
            "dev-seed refused: 'production' found in database URL."
            " Allowed: sqlite+aiosqlite: or postgresql+asyncpg:// on localhost.",
            err=True,
        )
        raise typer.Exit(code=1)

    if db_url.startswith("sqlite+aiosqlite:"):
        return

    if db_url.startswith("postgresql+asyncpg://"):
        parsed = urlsplit(db_url)
        host = parsed.hostname or ""
        if host not in {"localhost", "127.0.0.1", "::1"}:
            typer.echo(
                f"dev-seed refused: postgres host '{host}' is not local."
                " Allowed hosts: localhost, 127.0.0.1, ::1.",
                err=True,
            )
            raise typer.Exit(code=1)
        return

    typer.echo(
        f"dev-seed refused: unrecognised database URL scheme in '{db_url}'."
        " Allowed: sqlite+aiosqlite: or postgresql+asyncpg:// pointing at localhost.",
        err=True,
    )
    raise typer.Exit(code=1)


def _post_id(n: int) -> str:
    return f"dev-seed-post-{n:04d}"


def _mm_source_data(n: int, channel: str, channel_display: str, author: dict, msg: str) -> dict:
    post_id = _post_id(n)
    return {
        "post_id": post_id,
        "channel_id": f"ch-{channel}",
        "channel_name": channel,
        "channel_display_name": channel_display,
        "channel_type": "O",
        "team_name": "dev-team",
        "permalink": f"https://chat.localhost/dev-team/pl/{post_id}",
        "author_id": author["id"],
        "author_username": author["username"],
        "author_display_name": author["display_name"],
        "message": msg,
        "posted_at": (datetime.now(UTC) - timedelta(days=30 - n % 30)).isoformat(),
        "thread_root_id": None,
        "reply_count": (2 if n % 5 == 0 else 0),
        "update_at_ms": int((datetime.now(UTC) - timedelta(days=30 - n % 30)).timestamp() * 1000),
        "attachments": [],
    }


def _short_msg(n: int) -> str:
    phrases = [
        "Kan iemand even de documentatie bijwerken?",
        "Ik kijk er vanavond naar.",
        "Goed idee, laten we dat plannen.",
        "PR staat klaar voor review.",
        "Deployment gelukt!",
        "Even afwachten wat de klant zegt.",
        "Snel opgelost, goed gedaan.",
    ]
    return phrases[n % len(phrases)]


def _medium_msg(n: int) -> str:
    return (
        f"Update #{n}: de sprint-review staat gepland voor vrijdag. Punten op de agenda:\n\n"
        "- Demo van de nieuwe zoekfunctie\n"
        "- Terugkoppeling van het laatste [gebruikersonderzoek](https://example.localhost/doc)\n"
        "- Planning voor de volgende sprint\n\n"
        "Graag aanwezig zijn. Stuur alvast vragen door als je die hebt."
    )


def _long_msg(n: int) -> str:
    paras = [
        f"Alinea {i + 1}: uitleg over onderdeel {n}-{i} van de architectuur." for i in range(35)
    ]
    return "\n\n".join(paras)


def _message(n: int) -> str:
    t = n % 3
    if t == 0:
        return _short_msg(n)
    if t == 1:
        return _medium_msg(n)
    return _long_msg(n)


_AUTHORS = [
    {"id": "u-joost", "username": "joost", "display_name": "Joost Vermeer"},
    {"id": "u-amira", "username": "amira", "display_name": "Amira El Idrissi"},
    {"id": "u-pim", "username": "pim", "display_name": "Pim de Vries"},
    {"id": "u-sanne", "username": "sanne", "display_name": "Sanne Bakker"},
    {"id": "u-tariq", "username": "tariq", "display_name": "Tariq Ahmadi"},
]

_CHANNELS = [
    ("town-square", "Town Square"),
    ("dev-team", "Dev Team"),
    ("random", "Random"),
    ("aankondigingen", "Aankondigingen"),
    ("koffiehoek", "Koffiehoek"),
]

# file ids follow the devtools.fake_files prefix convention (alnum, so they
# pass the file-proxy's isalnum guard) and are served by a running fake-mm.
_IMAGE_ATTACHMENT = {
    "id": "devimg001",
    "name": "schema.png",
    "mime_type": "image/png",
    "width": 480,
    "height": 270,
    "size": 12345,
    "kind": "image",
}

_PDF_ATTACHMENT = {
    "id": "devpdf001",
    "name": "notitie.pdf",
    "mime_type": "application/pdf",
    "size": 4096,
    "kind": "pdf",
}

_HTML_ATTACHMENT = {
    "id": "devhtml001",
    "name": "rapport.html",
    "mime_type": "text/html",
    "size": 8192,
    "kind": "other",
}

# Server root for the seeded MM account. Points at a local fake-mm so seeded
# attachments (and avatars) resolve in a preview. Requires the backend to run
# with WAGGLE_DEV_ALLOW_INSECURE_BASE_URL=1 (create_app fail-fasts on that in
# production). Override for a fake-mm on another host/port.
_DEV_MM_BASE_URL = os.environ.get("WAGGLE_DEV_MM_BASE_URL", "http://localhost:18065")
# Sam's second server needs a distinct base_url string (unique per
# provider+base_url+user), but must still reach the same fake-mm - so swap the
# host to 127.0.0.1. Both resolve to the one fake-mm on that port.
_DEV_MM_BASE_URL_2 = _DEV_MM_BASE_URL.replace("localhost", "127.0.0.1")


async def _seed_into(session: AsyncSession) -> dict[str, int]:
    settings = get_settings()

    existing = (
        await session.execute(select(User).where(User.oidc_sub == DEV_SYNTHETIC_OIDC_SUB))
    ).scalar_one_or_none()
    if existing is None:
        synth = User(
            oidc_sub=DEV_SYNTHETIC_OIDC_SUB,
            email=DEV_SYNTHETIC_EMAIL,
            terms_accepted_at=utcnow(),
            terms_version=1,
        )
        session.add(synth)
        await session.flush()
    else:
        synth = existing

    uid = synth.id

    await session.execute(delete(OutgoingPost).where(OutgoingPost.user_id == uid))
    await session.execute(delete(Card).where(Card.user_id == uid))
    await session.execute(delete(ConnectedAccount).where(ConnectedAccount.user_id == uid))
    await session.execute(delete(SyncLog).where(SyncLog.user_id == uid))
    await session.execute(delete(SettingsRow).where(SettingsRow.user_id == uid))
    await session.flush()

    now = utcnow()
    cards: list[Card] = []
    n = 0

    # Reading-list cards: ~45 unread, ~15 bubble-up, ~25 read = 85 total
    for _i in range(45):
        ch, ch_disp = _CHANNELS[n % len(_CHANNELS)]
        author = _AUTHORS[n % len(_AUTHORS)]
        sd = _mm_source_data(n, ch, ch_disp, author, _message(n))
        card = Card(
            id=new_uuid(),
            user_id=uid,
            source="mattermost",
            source_id=f"dev-seed-{n}",
            track="reading_list",
            position=(n + 1) * 100,
            completed_at=None,
            bubble_up_at=None,
            created_at=now - timedelta(days=30 - n % 30),
            updated_at=now - timedelta(days=5 - n % 5),
            source_data=sd,
        )
        cards.append(card)
        n += 1

    for bub_i in range(15):
        ch, ch_disp = _CHANNELS[n % len(_CHANNELS)]
        author = _AUTHORS[n % len(_AUTHORS)]
        sd = _mm_source_data(n, ch, ch_disp, author, _message(n))
        card = Card(
            id=new_uuid(),
            user_id=uid,
            source="mattermost",
            source_id=f"dev-seed-{n}",
            track="reading_list",
            position=(n + 1) * 100,
            completed_at=None,
            bubble_up_at=now + timedelta(hours=bub_i + 1),
            created_at=now - timedelta(days=20 - bub_i),
            updated_at=now - timedelta(hours=bub_i),
            source_data=sd,
        )
        cards.append(card)
        n += 1

    for read_i in range(25):
        ch, ch_disp = _CHANNELS[n % len(_CHANNELS)]
        author = _AUTHORS[n % len(_AUTHORS)]
        sd = _mm_source_data(n, ch, ch_disp, author, _message(n))
        card = Card(
            id=new_uuid(),
            user_id=uid,
            source="mattermost",
            source_id=f"dev-seed-{n}",
            track="reading_list",
            position=(n + 1) * 100,
            completed_at=now - timedelta(days=read_i + 1),
            bubble_up_at=None,
            created_at=now - timedelta(days=25 - read_i),
            updated_at=now - timedelta(days=read_i + 1),
            source_data=sd,
        )
        cards.append(card)
        n += 1

    # Inbox cards: ~8 new, ~7 doe-nu, ~7 backlog, ~6 voltooid, ~4 bubble-up = 32 total
    for new_i in range(8):
        ch, ch_disp = _CHANNELS[n % len(_CHANNELS)]
        author = _AUTHORS[n % len(_AUTHORS)]
        sd = _mm_source_data(n, ch, ch_disp, author, _message(n))
        card = Card(
            id=new_uuid(),
            user_id=uid,
            source="mattermost",
            source_id=f"dev-seed-{n}",
            track="inbox",
            position=(n + 1) * 100,
            started_at=None,
            completed_at=None,
            viewed_at=None,
            bubble_up_at=None,
            created_at=now - timedelta(hours=new_i + 1),
            updated_at=now - timedelta(hours=new_i),
            source_data=sd,
        )
        cards.append(card)
        n += 1

    for doe_i in range(7):
        ch, ch_disp = _CHANNELS[n % len(_CHANNELS)]
        author = _AUTHORS[n % len(_AUTHORS)]
        sd = _mm_source_data(n, ch, ch_disp, author, _message(n))
        card = Card(
            id=new_uuid(),
            user_id=uid,
            source="mattermost",
            source_id=f"dev-seed-{n}",
            track="inbox",
            position=(n + 1) * 100,
            started_at=now - timedelta(hours=doe_i + 2),
            completed_at=None,
            viewed_at=now - timedelta(hours=doe_i + 3),
            bubble_up_at=None,
            created_at=now - timedelta(days=5 + doe_i),
            updated_at=now - timedelta(hours=doe_i + 2),
            source_data=sd,
        )
        cards.append(card)
        n += 1

    for back_i in range(7):
        ch, ch_disp = _CHANNELS[n % len(_CHANNELS)]
        author = _AUTHORS[n % len(_AUTHORS)]
        sd = _mm_source_data(n, ch, ch_disp, author, _message(n))
        card = Card(
            id=new_uuid(),
            user_id=uid,
            source="mattermost",
            source_id=f"dev-seed-{n}",
            track="inbox",
            position=(n + 1) * 100,
            started_at=None,
            completed_at=None,
            viewed_at=now - timedelta(days=back_i + 1),
            bubble_up_at=None,
            created_at=now - timedelta(days=10 + back_i),
            updated_at=now - timedelta(days=back_i + 1),
            source_data=sd,
        )
        cards.append(card)
        n += 1

    for done_i in range(6):
        ch, ch_disp = _CHANNELS[n % len(_CHANNELS)]
        author = _AUTHORS[n % len(_AUTHORS)]
        sd = _mm_source_data(n, ch, ch_disp, author, _message(n))
        card = Card(
            id=new_uuid(),
            user_id=uid,
            source="mattermost",
            source_id=f"dev-seed-{n}",
            track="inbox",
            position=(n + 1) * 100,
            started_at=now - timedelta(days=done_i + 2),
            completed_at=now - timedelta(days=done_i + 1),
            viewed_at=now - timedelta(days=done_i + 2),
            bubble_up_at=None,
            created_at=now - timedelta(days=15 + done_i),
            updated_at=now - timedelta(days=done_i + 1),
            source_data=sd,
        )
        cards.append(card)
        n += 1

    for bbup_i in range(4):
        ch, ch_disp = _CHANNELS[n % len(_CHANNELS)]
        author = _AUTHORS[n % len(_AUTHORS)]
        sd = _mm_source_data(n, ch, ch_disp, author, _message(n))
        card = Card(
            id=new_uuid(),
            user_id=uid,
            source="mattermost",
            source_id=f"dev-seed-{n}",
            track="inbox",
            position=(n + 1) * 100,
            started_at=None,
            completed_at=None,
            viewed_at=now - timedelta(hours=bbup_i + 1),
            bubble_up_at=now + timedelta(hours=bbup_i + 2),
            created_at=now - timedelta(days=3 + bbup_i),
            updated_at=now - timedelta(hours=bbup_i + 1),
            source_data=sd,
        )
        cards.append(card)
        n += 1

    # Add attachments (html / image / pdf cycling) to a few inbox cards - where
    # the focus view renders them inline - plus a few reading-list cards.
    _attach_cycle = [_HTML_ATTACHMENT, _IMAGE_ATTACHMENT, _PDF_ATTACHMENT]
    _attach_targets = [c for c in cards if c.track == "inbox"][:6]
    _attach_targets += [c for c in cards if c.track == "reading_list"][:3]
    for i, card in enumerate(_attach_targets):
        sd = dict(card.source_data)
        sd["attachments"] = [_attach_cycle[i % len(_attach_cycle)]]
        card.source_data = sd

    # Notes on cards from both tracks, including a completed one per track -
    # a note exempts a card from the retention sweep no matter its state, and
    # /notities lists both tracks. Text mirrors what someone actually jots on
    # a saved message, not a placeholder.
    _reading_unread = [c for c in cards if c.track == "reading_list" and c.completed_at is None]
    _reading_read = [c for c in cards if c.track == "reading_list" and c.completed_at is not None]
    _inbox_open = [c for c in cards if c.track == "inbox" and c.completed_at is None]
    _inbox_done = [c for c in cards if c.track == "inbox" and c.completed_at is not None]
    _notes: list[tuple[Card, str]] = [
        (_reading_unread[20], "Nog navragen bij Sanne of dit al in de sprintplanning staat."),
        (_reading_unread[30], "Handig voorbeeld voor de volgende onboarding-sessie."),
        (
            _reading_read[3],
            "Antwoord van Amira over de deadline - bewaren voor het jaarverslag.",
        ),
        (_inbox_open[9], "Actiepunt: deze week nog oppakken."),
        (_inbox_open[16], "Navragen bij Tariq of de fix al live staat."),
        (_inbox_done[2], "Referentie voor de volgende architectuurdiscussie."),
    ]
    for card, note in _notes:
        card.notes = note

    # ConnectedAccount must exist before cards so each card can carry its
    # account_id (sync/cleanup/avatar all resolve the server via that FK).
    account = ConnectedAccount(
        user_id=uid,
        provider="mattermost",
        base_url=_DEV_MM_BASE_URL,
        status="ok",
        meta={
            "base_url": _DEV_MM_BASE_URL,
            "username": "lokale-dev",
            "display_name": "Lokale dev",
            "label": "Lokale testserver",
        },
        token_encrypted=encrypt_token("dev-fake-token", settings.secret_key.get_secret_value()),
        last_verified_at=now - timedelta(minutes=5),
        last_sync_at=now - timedelta(minutes=2),
    )
    session.add(account)
    await session.flush()

    for card in cards:
        card.account_id = account.id
        session.add(card)
    await session.flush()

    # OutgoingPost rows on inbox cards
    inbox_cards = [c for c in cards if c.track == "inbox"]

    ikey_base = str(uuid.uuid4())[:8]

    op_scheduled1 = OutgoingPost(
        user_id=uid,
        card_id=inbox_cards[0].id,
        state=STATE_SCHEDULED,
        content="Geplande reactie 1.",
        scheduled_at=now + timedelta(hours=2),
        idempotency_key=f"{ikey_base}-s1",
    )
    op_scheduled2 = OutgoingPost(
        user_id=uid,
        card_id=inbox_cards[1].id,
        state=STATE_SCHEDULED,
        content="Geplande reactie 2.",
        scheduled_at=now + timedelta(hours=4),
        idempotency_key=f"{ikey_base}-s2",
    )
    op_sending = OutgoingPost(
        user_id=uid,
        card_id=inbox_cards[2].id,
        state=STATE_SENDING,
        content="Verstuur nu.",
        scheduled_at=now - timedelta(minutes=1),
        sending_attempts=1,
        last_attempt_at=now - timedelta(seconds=30),
        idempotency_key=f"{ikey_base}-snd",
    )
    op_failed1 = OutgoingPost(
        user_id=uid,
        card_id=inbox_cards[3].id,
        state=STATE_FAILED,
        content="Mislukte reactie.",
        scheduled_at=now - timedelta(hours=1),
        sending_attempts=3,
        last_error="Mattermost token verlopen.",
        cancellation_reason="token_expired",
        idempotency_key=f"{ikey_base}-f1",
    )
    op_failed2 = OutgoingPost(
        user_id=uid,
        card_id=inbox_cards[4].id,
        state=STATE_FAILED,
        content="Nog een mislukte reactie.",
        scheduled_at=now - timedelta(hours=2),
        sending_attempts=2,
        last_error="MM connection timeout.",
        cancellation_reason="mm_failure",
        idempotency_key=f"{ikey_base}-f2",
    )
    op_cancelled = OutgoingPost(
        user_id=uid,
        card_id=inbox_cards[5].id,
        state=STATE_CANCELLED,
        content="Geannuleerde reactie.",
        scheduled_at=now - timedelta(hours=3),
        cancellation_reason="cancelled_by_user",
        idempotency_key=f"{ikey_base}-c1",
    )
    op_draft = OutgoingPost(
        user_id=uid,
        card_id=inbox_cards[6].id,
        state=STATE_DRAFT,
        content="Concept-reactie.",
        scheduled_at=None,
        idempotency_key=None,
        created_at=now - timedelta(hours=3),
    )
    # Second draft, aged noticeably older, so /concept-berichten shows a list.
    # updated_at is set later by _age_primary_drafts, not here: the server-split
    # step below issues an UPDATE on some of these rows, and onupdate=utcnow on
    # that column would otherwise overwrite whatever we set at insert time.
    op_draft2 = OutgoingPost(
        user_id=uid,
        card_id=inbox_cards[7].id,
        state=STATE_DRAFT,
        content="Nog even checken of de link naar het document klopt voor ik dit verstuur.",
        scheduled_at=None,
        idempotency_key=None,
        created_at=now - timedelta(days=6),
    )
    op_sent = OutgoingPost(
        user_id=uid,
        card_id=inbox_cards[8].id,
        state=STATE_SENT,
        content="Dank voor de update, ik neem het mee naar het teamoverleg.",
        scheduled_at=now - timedelta(days=1, hours=2),
        sent_at=now - timedelta(days=1, hours=2) + timedelta(seconds=5),
        sent_post_id=_post_id(9999),
        sending_attempts=1,
        last_attempt_at=now - timedelta(days=1, hours=2),
        idempotency_key=f"{ikey_base}-sent1",
    )

    for op in [
        op_scheduled1,
        op_scheduled2,
        op_sending,
        op_failed1,
        op_failed2,
        op_cancelled,
        op_draft,
        op_draft2,
        op_sent,
    ]:
        op.account_id = account.id
        session.add(op)

    await session.flush()

    return {
        "reading_list": sum(1 for c in cards if c.track == "reading_list"),
        "inbox": sum(1 for c in cards if c.track == "inbox"),
        "accounts": 1,
        "outgoing_posts": 9,
    }


async def _seed_persona(
    session: AsyncSession,
    *,
    oidc_sub: str,
    email: str,
    reading: int,
    inbox: int,
    with_account: bool,
) -> dict[str, int]:
    """Seed a secondary dev persona with a modest, distinct card volume so
    the dev user-switcher shows clearly different states per user."""
    existing = (
        await session.execute(select(User).where(User.oidc_sub == oidc_sub))
    ).scalar_one_or_none()
    if existing is None:
        user = User(oidc_sub=oidc_sub, email=email, terms_accepted_at=utcnow(), terms_version=1)
        session.add(user)
        await session.flush()
    else:
        user = existing
    uid = user.id

    await session.execute(delete(OutgoingPost).where(OutgoingPost.user_id == uid))
    await session.execute(delete(Card).where(Card.user_id == uid))
    await session.execute(delete(ConnectedAccount).where(ConnectedAccount.user_id == uid))
    await session.execute(delete(SyncLog).where(SyncLog.user_id == uid))
    await session.execute(delete(SettingsRow).where(SettingsRow.user_id == uid))
    await session.flush()

    now = utcnow()
    account_id: str | None = None
    if with_account:
        host = email.split("@")[0]
        account = ConnectedAccount(
            user_id=uid,
            provider="mattermost",
            base_url=_DEV_MM_BASE_URL,
            status="ok",
            meta={
                "base_url": _DEV_MM_BASE_URL,
                "username": host,
                "display_name": host.capitalize(),
                "label": f"Testserver {host}",
            },
            token_encrypted=encrypt_token(
                "dev-fake-token", get_settings().secret_key.get_secret_value()
            ),
            last_verified_at=now - timedelta(minutes=5),
        )
        session.add(account)
        await session.flush()
        account_id = account.id

    for n in range(reading + inbox):
        ch, ch_disp = _CHANNELS[n % len(_CHANNELS)]
        author = _AUTHORS[n % len(_AUTHORS)]
        track = "reading_list" if n < reading else "inbox"
        session.add(
            Card(
                id=new_uuid(),
                user_id=uid,
                account_id=account_id,
                source="mattermost",
                source_id=f"dev-{oidc_sub}-{n}",
                track=track,
                position=(n + 1) * 100,
                created_at=now - timedelta(days=n % 14),
                updated_at=now - timedelta(hours=n % 24),
                source_data=_mm_source_data(n, ch, ch_disp, author, _message(n)),
            )
        )
    await session.flush()
    return {"reading_list": reading, "inbox": inbox, "accounts": 1 if with_account else 0}


# Secondary personas with distinct volumes; the primary (Sam) is seeded
# richly by _seed_into. Explicit so there is no registry-lookup fallback
# branch. (oidc_sub, email, reading, inbox, with_account).
_SECONDARY_SEED: list[tuple[str, str, int, int, bool]] = [
    ("dev-synthetic-noor", "noor@waggle.local", 12, 6, True),
    ("dev-synthetic-alex", "alex@waggle.local", 0, 0, False),
]


async def _split_primary_across_two_servers(session: AsyncSession) -> int:
    """Give the primary persona (Sam) a SECOND connected server and move
    every other card onto it, so the multi-server UI (server crumb,
    per-server banner) is visible straight from the seed.

    Returns the number of cards moved to the second server.
    """
    primary = (
        await session.execute(select(User).where(User.oidc_sub == DEV_SYNTHETIC_OIDC_SUB))
    ).scalar_one()
    now = utcnow()
    server2 = ConnectedAccount(
        user_id=primary.id,
        provider="mattermost",
        base_url=_DEV_MM_BASE_URL_2,
        status="ok",
        meta={
            "base_url": _DEV_MM_BASE_URL_2,
            "username": "lokale-dev",
            "display_name": "Lokale dev",
            "label": "Community-server",
        },
        token_encrypted=encrypt_token(
            "dev-fake-token", get_settings().secret_key.get_secret_value()
        ),
        last_verified_at=now - timedelta(minutes=12),
        last_sync_at=now - timedelta(minutes=9),
    )
    session.add(server2)
    await session.flush()

    cards = list(
        (
            await session.execute(
                select(Card)
                .where(Card.user_id == primary.id, Card.source == "mattermost")
                .order_by(Card.id)
            )
        )
        .scalars()
        .all()
    )
    moved_ids: list[str] = []
    for i, card in enumerate(cards):
        if i % 2 == 1:  # every other card -> the second server
            card.account_id = server2.id
            moved_ids.append(card.id)

    if moved_ids:
        ops = list(
            (await session.execute(select(OutgoingPost).where(OutgoingPost.card_id.in_(moved_ids))))
            .scalars()
            .all()
        )
        for op in ops:
            op.account_id = server2.id
    await session.flush()
    return len(moved_ids)


# Draft content -> intended age. Applied after the server-split step (whose
# account_id UPDATE would otherwise reset updated_at via onupdate=utcnow).
_DRAFT_AGES = {
    "Concept-reactie.": timedelta(minutes=20),
    "Nog even checken of de link naar het document klopt voor ik dit verstuur.": timedelta(days=4),
}


async def _age_primary_drafts(session: AsyncSession, user_id: str) -> None:
    now = utcnow()
    rows = list(
        (
            await session.execute(
                select(OutgoingPost).where(
                    OutgoingPost.user_id == user_id, OutgoingPost.state == STATE_DRAFT
                )
            )
        )
        .scalars()
        .all()
    )
    for op in rows:
        age = _DRAFT_AGES.get(op.content)
        if age is not None:
            op.updated_at = now - age
    await session.flush()


async def _dev_seed_async() -> None:
    settings = get_settings()
    _assert_safe_target(settings)

    async with session_scope() as session:
        counts = await _seed_into(session)
        moved = await _split_primary_across_two_servers(session)
        primary = (
            await session.execute(select(User).where(User.oidc_sub == DEV_SYNTHETIC_OIDC_SUB))
        ).scalar_one()
        await _age_primary_drafts(session, primary.id)
        for oidc_sub, email, reading, inbox, with_account in _SECONDARY_SEED:
            await _seed_persona(
                session,
                oidc_sub=oidc_sub,
                email=email,
                reading=reading,
                inbox=inbox,
                with_account=with_account,
            )

    typer.echo(
        f"Dev seed complete: reading_list={counts['reading_list']},"
        f" inbox={counts['inbox']},"
        f" accounts={counts['accounts'] + 1} (Sam has 2 servers;"
        f" {moved} cards on the 2nd 'Community-server'),"
        f" outgoing_posts={counts['outgoing_posts']}"
    )


def _main() -> None:
    import asyncio

    try:
        asyncio.run(_dev_seed_async())
    except typer.Exit as exc:
        # Run via `python -m` (not Typer's command runner), so a refused
        # target's typer.Exit would otherwise surface as an unhandled
        # traceback. Translate it to a clean SystemExit (code preserved) so
        # the safety-refusal path prints only its message.
        raise SystemExit(exc.exit_code) from None


if __name__ == "__main__":
    _main()
