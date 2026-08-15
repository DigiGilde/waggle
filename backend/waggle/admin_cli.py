"""Admin CLI: generate secrets + key rotation.

Usage:
    waggle generate-secrets      # print WAGGLE_SECRET_KEY=<random>
    waggle rotate-keys --from <old-key> --to <new-key>
"""

import argparse
import asyncio
import base64
import secrets
from collections.abc import Sequence

from sqlalchemy import select


def generate_secrets() -> None:
    """Generate a new WAGGLE_SECRET_KEY (32 bytes, base64-url)."""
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
    asyncio.run(_rotate_keys_async(from_key, to_key))


async def _rotate_keys_async(from_key: str, to_key: str) -> None:
    import sqlalchemy as sa

    from .crypto import (
        CARD_CONTENT_DOMAIN,
        OUTGOING_CONTENT_DOMAIN,
        decrypt_oidc_token,
        decrypt_token,
        encrypt_oidc_token,
        encrypt_token,
        fernet_for_domain,
    )
    from .db import get_session_factory
    from .models.account import ConnectedAccount
    from .models.oidc_session import OidcSession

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

        await session.commit()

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


def main(argv: Sequence[str] | None = None) -> None:
    args = build_parser().parse_args(argv)
    if args.command == "generate-secrets":
        generate_secrets()
    else:
        rotate_keys(args.from_key, args.to_key)


if __name__ == "__main__":
    main()
