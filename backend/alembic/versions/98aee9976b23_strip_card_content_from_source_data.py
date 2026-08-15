"""Strip card content from source_data

Revision ID: 98aee9976b23
Revises: e5a9c31d7f02
Create Date: 2026-08-15

cards.source_data keeps the refs that point back at the Mattermost post
(post_id, channel_id, channel_name, permalink, thread_root_id, plus the
transient auto_done_reason). The message, author, attachments and counts are
dropped: they are served live by POST /api/mm/cards/content from now on.

Data-only, and one-way. The column is Fernet ciphertext since e5a9c31d7f02,
so every row is decrypted, filtered and re-encrypted here - which means this
revision needs the current WAGGLE_SECRET_KEY, exactly like that one.
"""

import json

import sqlalchemy as sa
from alembic import op

from waggle.config import get_settings
from waggle.crypto import CARD_CONTENT_DOMAIN, fernet_for_domain

revision = "98aee9976b23"
down_revision = "e5a9c31d7f02"
branch_labels = None
depends_on = None

_REF_KEYS = (
    "post_id",
    "channel_id",
    "channel_name",
    "permalink",
    "thread_root_id",
    "auto_done_reason",
)


def upgrade() -> None:
    conn = op.get_bind()
    settings = get_settings()
    fernet = fernet_for_domain(
        CARD_CONTENT_DOMAIN,
        settings.secret_key.get_secret_value(),
        settings.secret_key_legacy.get_secret_value() or None,
    )
    cards = sa.table(
        "cards", sa.column("id", sa.Uuid()), sa.column("source_data", sa.LargeBinary())
    )

    params = []
    for row_id, blob in conn.execute(sa.select(cards.c.id, cards.c.source_data)).fetchall():
        stored = json.loads(fernet.decrypt(bytes(blob)).decode("utf-8"))
        # A row this build never wrote (hand-edited, imported) may hold anything.
        if not isinstance(stored, dict):
            continue
        refs = {k: v for k, v in stored.items() if k in _REF_KEYS}
        if refs == stored:
            continue
        params.append({"row_id": row_id, "blob": fernet.encrypt(json.dumps(refs).encode("utf-8"))})

    if params:
        conn.execute(
            sa.update(cards)
            .where(cards.c.id == sa.bindparam("row_id"))
            .values(source_data=sa.bindparam("blob")),
            params,
        )


def downgrade() -> None:
    # Nothing to put back: the stripped content is unrecoverable by design.
    # The schema is untouched, so the chain reverses regardless.
    pass
