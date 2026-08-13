"""Dev-only persona registry for the synthetic-auth user-switcher.

Lives outside the `waggle` package on purpose: these personas are a
development affordance and must not ship in the production container image,
which copies `backend/waggle` and nothing else. `create_app` imports this
module only when WAGGLE_DEV_SYNTHETIC_AUTH=1 - a setting the Settings
validator forbids in production - and hands the list to
`waggle.config.register_dev_personas`.

The first entry IS the primary synthetic user (so {"sub": "waggle-user"}
cookies and existing e2e/integration tests resolve to it unchanged). The
switcher is gated to this fixed allowlist, so it can never name an arbitrary
real user.
"""

from __future__ import annotations

from waggle.config import DEV_SYNTHETIC_EMAIL, DEV_SYNTHETIC_OIDC_SUB

DEV_SYNTHETIC_USERS: list[dict[str, str]] = [
    {
        "key": "sam",
        "oidc_sub": DEV_SYNTHETIC_OIDC_SUB,
        "email": DEV_SYNTHETIC_EMAIL,
        "name": "Sam (veel kaarten)",
    },
    {
        "key": "noor",
        "oidc_sub": "dev-synthetic-noor",
        "email": "noor@waggle.local",
        "name": "Noor (weinig kaarten)",
    },
    {
        "key": "alex",
        "oidc_sub": "dev-synthetic-alex",
        "email": "alex@waggle.local",
        "name": "Alex (leeg)",
    },
]


def synthetic_user_directory() -> list[dict[str, str]]:
    """Public-safe persona list for the dev /api/config response."""
    return [{"key": u["key"], "name": u["name"]} for u in DEV_SYNTHETIC_USERS]
