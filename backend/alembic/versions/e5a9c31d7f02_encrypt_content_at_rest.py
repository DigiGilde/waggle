"""Encrypt card and outgoing content at rest

Revision ID: e5a9c31d7f02
Revises: 8b41c07ad2e6
Create Date: 2026-08-15

cards.source_data, cards.notes and outgoing_posts.content become Fernet
ciphertext (bytea) under their own HKDF domains. Existing rows are converted
in place with the current WAGGLE_SECRET_KEY, so this revision needs that
secret and is not rolling-safe: a pod still running the previous release
cannot read the converted columns.
"""

import json

import sqlalchemy as sa
from alembic import op

from waggle.config import get_settings
from waggle.crypto import CARD_CONTENT_DOMAIN, OUTGOING_CONTENT_DOMAIN, fernet_for_domain

revision = "e5a9c31d7f02"
down_revision = "8b41c07ad2e6"
branch_labels = None
depends_on = None

# (table, column, HKDF domain, plain SQL type to convert from/to)
_COLUMNS = (
    ("cards", "source_data", CARD_CONTENT_DOMAIN, sa.JSON()),
    ("cards", "notes", CARD_CONTENT_DOMAIN, sa.Text()),
    ("outgoing_posts", "content", OUTGOING_CONTENT_DOMAIN, sa.Text()),
)


def _fernet(domain: bytes):
    settings = get_settings()
    return fernet_for_domain(
        domain,
        settings.secret_key.get_secret_value(),
        settings.secret_key_legacy.get_secret_value() or None,
    )


def _tables(column: str, plain_type: sa.types.TypeEngine, table: str):
    plain = sa.table(table, sa.column("id", sa.Uuid()), sa.column(column, plain_type))
    enc = sa.table(table, sa.column("id", sa.Uuid()), sa.column(f"{column}_enc", sa.LargeBinary()))
    return plain, enc


def upgrade() -> None:
    conn = op.get_bind()
    for table, column, domain, plain_type in _COLUMNS:
        fernet = _fernet(domain)
        is_json = isinstance(plain_type, sa.JSON)
        plain, enc = _tables(column, plain_type, table)

        op.add_column(table, sa.Column(f"{column}_enc", sa.LargeBinary(), nullable=True))

        rows = conn.execute(sa.select(plain.c.id, plain.c[column])).fetchall()
        params = []
        for row_id, value in rows:
            text_value = json.dumps(value) if is_json else (value or "")
            params.append({"row_id": row_id, "blob": fernet.encrypt(text_value.encode("utf-8"))})
        if params:
            conn.execute(
                sa.update(enc)
                .where(enc.c.id == sa.bindparam("row_id"))
                .values({f"{column}_enc": sa.bindparam("blob")}),
                params,
            )

        op.drop_column(table, column)
        op.alter_column(table, f"{column}_enc", new_column_name=column, nullable=False)


def downgrade() -> None:
    conn = op.get_bind()
    for table, column, domain, plain_type in _COLUMNS:
        fernet = _fernet(domain)
        is_json = isinstance(plain_type, sa.JSON)

        op.add_column(table, sa.Column(f"{column}_plain", plain_type, nullable=True))
        cipher = sa.table(table, sa.column("id", sa.Uuid()), sa.column(column, sa.LargeBinary()))
        plain = sa.table(
            table, sa.column("id", sa.Uuid()), sa.column(f"{column}_plain", plain_type)
        )

        rows = conn.execute(sa.select(cipher.c.id, cipher.c[column])).fetchall()
        params = []
        for row_id, blob in rows:
            text_value = fernet.decrypt(bytes(blob)).decode("utf-8")
            params.append(
                {"row_id": row_id, "val": json.loads(text_value) if is_json else text_value}
            )
        if params:
            conn.execute(
                sa.update(plain)
                .where(plain.c.id == sa.bindparam("row_id"))
                .values({f"{column}_plain": sa.bindparam("val")}),
                params,
            )

        op.drop_column(table, column)
        op.alter_column(table, f"{column}_plain", new_column_name=column, nullable=False)
