"""The API reference: a ReDoc page at /api/docs.

This module owns everything the reference says about itself - the prose under
the title, the groups the operations are sorted into, and the page that renders
them.

Three things here look like they could be simplified and cannot:

- The paths sit under API_URL_PREFIX because that is the only prefix the ingress
  routes to this service (WDR-0002). FastAPI's defaults put them at the root,
  where a deployment never reaches them, and local runs would not notice.
- The bundle is served from the frontend, not a CDN and not this image:
  `script-src 'self'` blocks the CDN.
- The page sends its own CSP. ReDoc builds its search index in a blob worker,
  so without `worker-src blob:` the page renders in full and search silently
  returns nothing.
"""

from fastapi import FastAPI
from fastapi.openapi.docs import get_redoc_html
from fastapi.responses import HTMLResponse

from ..config import API_URL_PREFIX
from .middleware import CSP

OPENAPI_URL = f"{API_URL_PREFIX}/openapi.json"
DOCS_URL = f"{API_URL_PREFIX}/docs"

API_DESCRIPTION = """
Waggle turns messages you saved in Mattermost into cards: a todo list for what
you are working on and a reading list for the rest. This is the HTTP API behind
the web app, and the API a command-line client would speak.

**Base path.** Every route lives under `/api`, on the same origin as the web
app. A deployment routes `/api` here and everything else to the frontend.

**Authentication.** A session cookie, named in the `SessionCookie` security
scheme and required by every operation that declares it. The cookie carries the
`__Host-` prefix in production and not in development, where the prefix's
`Secure` requirement cannot be met, so the scheme names the one this deployment
sets. It is issued by the OIDC login flow (`GET /api/auth/login` to the identity
provider, back to `GET /api/auth/callback`); there is no token endpoint and no
API key, so a client gets the cookie by walking a browser through that redirect.
`GET /api/auth/me` says whose cookie it is.

**Ownership.** Every row belongs to one user. An id that belongs to someone
else answers 404 rather than 403, so nothing leaks about what exists.

**CSRF.** POST, PUT, PATCH and DELETE are refused when the request carries an
`Origin` outside the server's allow-list, or a `Sec-Fetch-Site: cross-site`.
A client that sends neither header is unaffected.

**Errors.** `{"detail": "..."}`, except under `/api/me`, which answers RFC 9457
`application/problem+json`. Many `detail` strings are Dutch on purpose: the web
UI renders them verbatim.

**Rate limits.** Counted per authenticated user, falling back to the client IP
before login. Every operation that carries one names its budget and declares
the 429 it answers with. That 429 is `{"error": "Rate limit exceeded: 60 per 1
minute"}` - plain JSON, also under `/api/me` - and carries no `Retry-After`,
so the window to wait out is the one in the body.
"""

# The groups follow what a client author looks for, not the router module a
# route happens to live in, and the order here is the reading order ReDoc
# renders. `test_openapi_document.py` fails when a router uses a tag that is
# not described here, or when a tag described here is used by nothing.
OPENAPI_TAGS: list[dict[str, str]] = [
    {
        "name": "auth",
        "description": (
            "Signing in, the current identity, and signing out. Three of these "
            "four are not callable from a client: see each operation."
        ),
    },
    {
        "name": "account",
        "description": (
            "The caller's own Waggle account, under `/api/me`: accepting the "
            "terms, exporting and importing all of its data, and deleting it."
        ),
    },
    {
        "name": "linked-servers",
        "description": (
            "The Mattermost servers this account is linked to, under "
            "`/api/accounts`. One row per server; the token is verified against "
            "the server before the link is stored and is never handed back."
        ),
    },
    {
        "name": "sync",
        "description": (
            "Pulling saved messages from Mattermost into cards. Triggers return "
            "as soon as the work is queued, so poll `/api/sync/status` for the "
            "outcome."
        ),
    },
    {
        "name": "cards",
        "description": (
            "Cards are Waggle's unit of work: one saved Mattermost message, plus "
            "the track it sits in, its position, its notes and its timestamps. "
            "Writing to a card's thread is under **messages**, its draft under "
            "**drafts**, its queued posts under **scheduled-posts**."
        ),
    },
    {
        "name": "drafts",
        "description": (
            "Unsent message bodies the server keeps for the composer. Two kinds: "
            "one draft per card (a reply in that card's thread), and standalone "
            "new-message drafts that carry their own target. Neither has ever "
            "reached Mattermost."
        ),
    },
    {
        "name": "messages",
        "description": (
            "Writes that reach Mattermost immediately: a reply in a card's "
            "thread, a new message to a channel or person, and emoji reactions. "
            "All of these are refused with 503 while the server runs with "
            "`WAGGLE_DRY_RUN=1`."
        ),
    },
    {
        "name": "scheduled-posts",
        "description": (
            "Messages queued for a moment in the future. A background runner "
            "sends them; until it locks a row you can edit, reschedule, send it "
            "now or cancel it. After that the row is terminal and answers 410."
        ),
    },
    {
        "name": "statuses",
        "description": (
            "The caller's custom status in Mattermost: what is set now, and the "
            "statuses planned for later. A background runner sets a status at "
            "its begin and clears it at its end, unless something else was set since."
        ),
    },
    {
        "name": "attachments",
        "description": (
            "Uploading a file to send later. An upload is parked on the server "
            "and answers with a `ref`; the ref is the currency every send path "
            "takes. Nothing is pushed to Mattermost until the message goes out."
        ),
    },
    {
        "name": "mattermost",
        "description": (
            "Read-through lookups against a linked server, using the stored "
            "token so the client never handles it: thread contents, avatars, "
            "files, custom emoji, send targets and mention candidates. Mattermost "
            "itself decides what the token may see."
        ),
    },
    {
        "name": "settings",
        "description": "Per-user preferences: sync interval, theme, retention, seen hints.",
    },
]

# Shipped by the frontend container from frontend/public/. Absent when the
# backend runs on its own without WAGGLE_STATIC_DIR.
REDOC_JS_URL = "/redoc.standalone.js"

DOCS_CSP = f"{CSP}; worker-src blob:"


def register_docs(app: FastAPI) -> None:
    """Mount the ReDoc page. The OpenAPI document itself is served by FastAPI."""

    @app.get(DOCS_URL, include_in_schema=False)
    async def redoc_page() -> HTMLResponse:
        page = get_redoc_html(
            openapi_url=OPENAPI_URL,
            title=f"{app.title} API reference",
            redoc_js_url=REDOC_JS_URL,
            redoc_favicon_url="/favicon.svg",
            with_google_fonts=False,
        )
        # The security-header middleware uses setdefault, so this wins.
        page.headers["Content-Security-Policy"] = DOCS_CSP
        return page
