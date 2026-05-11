"""Admin CLI: generate secrets + key rotation.

Usage:
    waggle generate-secrets      # print WAGGLE_SECRET_KEY=<random>
    waggle rotate-keys --from <old-key> --to <new-key>
"""

import asyncio
import base64
import secrets

import typer
from sqlalchemy import select

app = typer.Typer(help="Waggle admin utilities.")


@app.command("generate-secrets")
def generate_secrets() -> None:
    """Generate a new WAGGLE_SECRET_KEY (32 bytes, base64-url)."""
    raw = secrets.token_bytes(32)
    key = base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")
    typer.echo(f"WAGGLE_SECRET_KEY={key}")


@app.command("rotate-keys")
def rotate_keys(
    from_key: str = typer.Option(..., "--from", help="Current WAGGLE_SECRET_KEY value"),
    to_key: str = typer.Option(..., "--to", help="New WAGGLE_SECRET_KEY value"),
) -> None:
    """Re-encrypt all account + oidc-session tokens from --from to --to.

    Idempotent: rows already decryptable with --to are skipped.

    After running:
    1. Set WAGGLE_SECRET_KEY=<new> in production env
    2. Set WAGGLE_SECRET_KEY_LEGACY=<old> for ~24h to cover in-flight requests
    3. Restart the backend
    4. Remove WAGGLE_SECRET_KEY_LEGACY after the window closes
    """
    asyncio.run(_rotate_keys_async(from_key, to_key))


async def _rotate_keys_async(from_key: str, to_key: str) -> None:
    from .crypto import decrypt_oidc_token, decrypt_token, encrypt_oidc_token, encrypt_token
    from .db import get_session_factory
    from .models.account import ConnectedAccount
    from .models.oidc_session import OidcSession

    sm = get_session_factory()

    re_account = re_oidc = skipped = 0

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
                typer.echo(f"WARNING: account {acc.id} cannot decrypt with --from: {e}")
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
                    typer.echo(f"WARNING: session {s.id} field {field} undecryptable: {e}")
                    continue
                setattr(s, field, encrypt_oidc_token(plain, to_key))
                re_oidc += 1

        await session.commit()

    typer.echo(
        f"Re-encrypted: {re_account} account-tokens, {re_oidc} oidc-tokens."
        f" Skipped (already migrated): {skipped}."
    )


if __name__ == "__main__":
    app()
