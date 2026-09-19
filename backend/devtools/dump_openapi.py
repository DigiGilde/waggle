"""Write the FastAPI OpenAPI document as JSON, for the frontend type generator.

Lives outside the `waggle` package on purpose: it is tooling and must not ship
in the production container image. Entry point:
`python -m devtools.dump_openapi [output-path]` (stdout when no path is given).
See `just gen-types` / `npm run gen:types`.
"""

from __future__ import annotations

import base64
import json
import os
import sys
from pathlib import Path

# Encoded rather than written out: `create_app` derives the OIDC state-signing
# key from this value, so it has to be 32 bytes of real urlsafe base64 or the
# decode raises binascii.Error. Encoding it here says that, and keeps a
# high-entropy literal that is not a secret out of the file.
_PLACEHOLDER_SECRET = base64.urlsafe_b64encode(b"openapi-dump placeholder key    ").decode()

# The document must not depend on the developer's `.env`: `dev_synthetic_auth`
# decides whether the dev-only routers are mounted, `environment` and
# `cookie_name_base` decide what the session-cookie security scheme is called,
# and `secret_key` is required before the app can be built at all. All are
# pinned here so the same input always yields the same document, on a laptop
# and in CI.
_ENV = {
    "WAGGLE_SECRET_KEY": _PLACEHOLDER_SECRET,
    "WAGGLE_ENVIRONMENT": "development",
    # Required to construct Settings; no connection is ever opened.
    "WAGGLE_DATABASE_URL": "postgresql+asyncpg://openapi:dump@127.0.0.1:5432/openapi",
    # 1, not 0: the generated types should cover every route the app can
    # serve, including the dev-only ones.
    "WAGGLE_DEV_SYNTHETIC_AUTH": "1",
    # The security scheme names the cookie, and the cookie's name is
    # configurable; without this pin a developer's .env renames it in the
    # document and the drift gate fires on an unrelated local setting.
    "WAGGLE_COOKIE_NAME_BASE": "waggle_session",
    "WAGGLE_DEV_ALLOW_INSECURE_BASE_URL": "0",
    "WAGGLE_DEV_MM_MOCK": "0",
    # 0, unlike the default: the dev-only routes above are pinned in because
    # the frontend calls them, and nothing calls the probe.
    "WAGGLE_REQUEST_META_PROBE": "0",
}


def build_document() -> dict[str, object]:
    os.environ.update(_ENV)

    from waggle.config import get_settings
    from waggle.main import create_app

    # A fresh app, not `waggle.main.app`: that one is built at import time, so
    # anything that imported the module earlier would hand back a document built
    # under the caller's environment instead of the pinned one. The cached
    # Settings has to go with it, for the same reason.
    get_settings.cache_clear()

    return create_app(enable_lifespan=False).openapi()


def render(document: dict[str, object]) -> str:
    # sort_keys because an unsorted dump reorders on unrelated changes, which
    # turns the drift diff into noise.
    return json.dumps(document, indent=2, sort_keys=True) + "\n"


def main(argv: list[str]) -> int:
    text = render(build_document())

    if argv:
        target = Path(argv[0])
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text, encoding="utf-8")
    else:
        sys.stdout.write(text)

    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
