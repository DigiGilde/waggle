"""Admin CLI: generate secrets + key rotation.

Usage:
    waggle generate-secrets      # print WAGGLE_SECRET_KEY=<random>
    waggle rotate-keys --from <old-key> --to <new-key>

Both commands log through the app's structlog pipeline alongside their print()
output; a rotation also writes an `admin_key_rotation` audit row, because it
touches every encrypted column in the database.
"""

import argparse
import asyncio
import base64
import secrets
import sys
from collections.abc import Sequence

import structlog
from sqlalchemy import select

log = structlog.get_logger(__name__)


def generate_secrets() -> None:
    """Generate a new WAGGLE_SECRET_KEY (32 bytes, base64-url)."""
    # No audit row: this may run before there is a database.
    log.info("admin_cli", tool="generate-secrets", result="success")
    raw = secrets.token_bytes(32)
    key = base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")
    print(f"WAGGLE_SECRET_KEY={key}")


def rotate_keys(from_key: str, to_key: str) -> None:
    """Re-encrypt all tokens and encrypted content columns from --from to --to.

    Idempotent: rows already decryptable with --to are skipped.

    After running:
    1. Set WAGGLE_SECRET_KEY=<new> in production env
    2. Set WAGGLE_SECRET_KEY_LEGACY=<old> for ~24h to cover in-flight requests
    3. Restart the backend
    4. Remove WAGGLE_SECRET_KEY_LEGACY after the window closes
    """
    log.info("admin_cli", tool="rotate-keys", result="started")
    try:
        asyncio.run(_rotate_keys_async(from_key, to_key))
    except Exception as exc:
        # The success row dies with the rolled-back transaction, so the failure
        # needs a session of its own.
        log.exception("admin_cli", tool="rotate-keys", result="failure")
        asyncio.run(_audit_rotation_failure(type(exc).__name__))
        raise


async def _audit_rotation_failure(reason: str) -> None:
    from .db import get_session_factory
    from .models.audit_event import AuditEventType
    from .services import audit_service

    try:
        async with get_session_factory()() as session:
            await audit_service.emit_event(
                session,
                AuditEventType.ADMIN_KEY_ROTATION,
                {"tool": "rotate-keys", "outcome": "failure", "reason": reason},
            )
            await session.commit()
    except Exception:
        log.exception("admin_cli_audit_failed", tool="rotate-keys")


async def _rotate_keys_async(from_key: str, to_key: str) -> None:
    import sqlalchemy as sa

    from .crypto import (
        CARD_CONTENT_DOMAIN,
        OUTGOING_CONTENT_DOMAIN,
        PLANNED_STATUS_DOMAIN,
        decrypt_oidc_token,
        decrypt_token,
        encrypt_oidc_token,
        encrypt_token,
        fernet_for_domain,
    )
    from .db import get_session_factory
    from .models.account import ConnectedAccount
    from .models.audit_event import AuditEventType
    from .models.oidc_session import OidcSession
    from .services import audit_service

    sm = get_session_factory()

    re_account = re_oidc = re_content = skipped = 0

    async with sm() as session:
        # ConnectedAccount rows - Mattermost token_encrypted
        accounts = (await session.execute(select(ConnectedAccount))).scalars().all()
        for acc in accounts:
            try:
                # Probe with new key first - if it works, already migrated.
                decrypt_token(acc.token_encrypted, to_key)
                skipped += 1
                continue
            except Exception:  # noqa: BLE001, S110 - probe-decrypt; any failure means not-yet-migrated
                pass
            try:
                plain = decrypt_token(acc.token_encrypted, from_key)
            except Exception as e:  # noqa: BLE001 - undecryptable row: warn and skip, never crash
                print(f"WARNING: account {acc.id} cannot decrypt with --from: {e}")
                continue
            acc.token_encrypted = encrypt_token(plain, to_key)
            re_account += 1

        # OidcSession rows - 3 token fields each
        sessions = (await session.execute(select(OidcSession))).scalars().all()
        for s in sessions:
            for field in (
                "access_token_encrypted",
                "refresh_token_encrypted",
                "id_token_encrypted",
            ):
                ciphertext = getattr(s, field)
                if not ciphertext:
                    continue
                try:
                    decrypt_oidc_token(ciphertext, to_key)
                    skipped += 1
                    continue
                except Exception:  # noqa: BLE001, S110 - probe-decrypt; any failure means not-yet-migrated
                    pass
                try:
                    plain = decrypt_oidc_token(ciphertext, from_key)
                except Exception as e:  # noqa: BLE001 - undecryptable field: warn and skip, never crash
                    print(f"WARNING: session {s.id} field {field} undecryptable: {e}")
                    continue
                setattr(s, field, encrypt_oidc_token(plain, to_key))
                re_oidc += 1

        # Encrypted content columns - raw table clauses, not the ORM: the
        # mapped types would decrypt with the process settings, not --from/--to.
        for table, columns, domain in (
            ("cards", ("source_data", "notes"), CARD_CONTENT_DOMAIN),
            ("outgoing_posts", ("content",), OUTGOING_CONTENT_DOMAIN),
            ("planned_statuses", ("text",), PLANNED_STATUS_DOMAIN),
        ):
            clause = sa.table(
                table,
                sa.column("id", sa.Uuid()),
                *(sa.column(c, sa.LargeBinary()) for c in columns),
            )
            from_fernet = fernet_for_domain(domain, from_key)
            to_fernet = fernet_for_domain(domain, to_key)
            rows = (await session.execute(sa.select(clause))).all()
            for row in rows:
                for idx, column in enumerate(columns, start=1):
                    blob = bytes(row[idx])
                    try:
                        to_fernet.decrypt(blob)
                        skipped += 1
                        continue
                    except Exception:  # noqa: BLE001, S110 - probe-decrypt; any failure means not-yet-migrated
                        pass
                    try:
                        plain = from_fernet.decrypt(blob)
                    except Exception as e:  # noqa: BLE001 - undecryptable cell: warn and skip, never crash
                        print(f"WARNING: {table} {row[0]} column {column} undecryptable: {e}")
                        continue
                    await session.execute(
                        sa.update(clause)
                        .where(clause.c.id == row[0])
                        .values({column: to_fernet.encrypt(plain)})
                    )
                    re_content += 1

        counts = {
            "account_tokens": re_account,
            "oidc_tokens": re_oidc,
            "content_cells": re_content,
            "skipped": skipped,
        }
        await audit_service.emit_event(
            session,
            AuditEventType.ADMIN_KEY_ROTATION,
            {"tool": "rotate-keys", "outcome": "success", **counts},
        )
        await session.commit()

    log.info("admin_cli", tool="rotate-keys", result="success", **counts)
    print(
        f"Re-encrypted: {re_account} account-tokens, {re_oidc} oidc-tokens,"
        f" {re_content} content-cells. Skipped (already migrated): {skipped}."
    )


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="waggle", description="Waggle admin utilities.")
    sub = parser.add_subparsers(dest="command", required=True)

    sub.add_parser(
        "generate-secrets",
        help="Generate a new WAGGLE_SECRET_KEY (32 bytes, base64-url).",
    )

    rotate = sub.add_parser(
        "rotate-keys",
        help="Re-encrypt all account + oidc-session tokens from --from to --to.",
        description=rotate_keys.__doc__,
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    # `from` is a keyword, so the flag cannot supply its own dest.
    rotate.add_argument(
        "--from",
        dest="from_key",
        metavar="KEY",
        required=True,
        help="Current WAGGLE_SECRET_KEY value",
    )
    rotate.add_argument(
        "--to", dest="to_key", metavar="KEY", required=True, help="New WAGGLE_SECRET_KEY value"
    )

    return parser


def _configure_logging_best_effort() -> None:
    """Route CLI lines through the app pipeline: stderr, redacted, same shape.

    stderr keeps `waggle generate-secrets >> .env` pasteable, and a failure to
    configure is tolerated: that command runs before there is a secret to load.
    """
    from .logging_config import configure_logging

    try:
        configure_logging()
    except Exception as exc:  # noqa: BLE001 - an unloadable config must not block the CLI
        print(f"WARNING: logging not configured: {exc}", file=sys.stderr)


def main(argv: Sequence[str] | None = None) -> None:
    _configure_logging_best_effort()
    args = build_parser().parse_args(argv)
    if args.command == "generate-secrets":
        generate_secrets()
    else:
        rotate_keys(args.from_key, args.to_key)


if __name__ == "__main__":
    main()
