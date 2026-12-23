# Waggle

A personal command centre for saved Mattermost messages.

> ### **EXPERIMENTAL - NOT PRODUCTION READY**
>
> **Waggle is an individual experiment** by an employee of the Dutch central
> government, published as open source for learning, sharing and discussion.
>
> It is **known not to meet (yet)** the requirements and standards that the
> Dutch government sets for production software, including but not limited to:
>
> - **Information security**: no BIO/ISO 27001 assessment (BIO is the Dutch
>   government baseline for information security), no penetration test, no
>   formal threat-model review.
> - **Privacy**: no DPIA carried out; not assessed for GDPR suitability. Not
>   suitable for processing special-category or otherwise sensitive personal
>   data.
> - **Accessibility**: not tested against WCAG 2.2 / EN 301 549.
> - **Standards**: not assessed against the [NeRDS](https://minbzk.github.io/NeRDS/)
>   guidelines or the "comply or explain" standards of Forum Standaardisatie.
> - **Operations**: no formal maintenance, no SLA, no support channel, no
>   continuity guarantee. It may break or stop without notice.
> - **Architecture**: single-user, local deploy. No scalability, no high
>   availability, no audit logging, no role-based access control.
>
> Use at your own risk and for exploratory purposes only. Contributions,
> feedback and issues are very welcome - this is a learning environment.

## What does Waggle do?

- Imports your saved (flagged) Mattermost posts into a **Focus view** with five
  sections (Doe nu / Nieuw / Backlog / Bubble up in de toekomst / Voltooid) plus
  a separate **reading list**.
- **Completing** a card automatically unsaves the message in Mattermost (with
  retry/backoff).
- An **external unsave** in Mattermost automatically completes the card: one
  mental model, one source of truth.
- Rich preview per card: markdown body, attachments (images in a lightbox,
  files as chips), author avatar, thread context, notes.
- **Search** ("Zoeken") through every channel and conversation you are in, on
  all connected servers, with filters on person, channel and period. The
  Mattermost server does the searching, and Waggle stores no messages for it. A
  word also finds its other Dutch forms ("vergadering" finds "vergaderingen")
  unless you switch on "Zoek precies wat ik typ". The same field finds your
  notes, concepts and posts that were not sent, in a group "In Waggle".
- Bubble-up: defer a card to a moment in the future.
- Blocked flag: mark that you are waiting on someone else.
- A card stays in "Nieuw", also after you opened it, until you choose what to do
  with it.
- Dark/light theme, full keyboard navigation.

Note that the user interface is in Dutch; the section names above are the
literal labels in the app.

## Architecture

- **Backend**: Python 3.15 + FastAPI + SQLAlchemy async + Postgres (dev and
  prod). Tokens encrypted at rest with Fernet (HKDF domain-separated key).
  Auth via a signed session cookie. Rate limiting + Origin check as CSRF
  protection.
- **Frontend**: Vue 3.5 (Composition API + `<script setup>`) + Vite +
  TypeScript + TanStack Vue Query + Vue Router. NLDD design system (Lit web
  components + design tokens, OKLCH, dark/light).
- **Sync**: an asyncio loop inside the FastAPI lifespan, concurrency guarded by
  an `asyncio.Lock`. Default interval 5 min (configurable 1-60 min).

## Dev quickstart

Requires: Postgres running (see "Local dev stack" below) and
`WAGGLE_DATABASE_URL` set in `.env`. The backend has no fallback database and
will not start without it.

```bash
# Backend
cd backend
uv sync
uv run waggle generate-secrets      # → WAGGLE_SECRET_KEY=...
# Put the value in a local .env file next to pyproject.toml.
# Login goes through OIDC (start Keycloak via compose.dev.yaml) or through the
# dev-only synthetic-auth fallback (WAGGLE_DEV_SYNTHETIC_AUTH=1).
uv run uvicorn waggle.main:app --reload --port 8000
```

```bash
# Frontend (separate terminal)
cd frontend
npm install
npm run dev     # → http://localhost:5173
```

Or everything through the justfile:
```bash
just dev-backend     # backend with reload on :8000
just dev-frontend    # vite dev server on :5173
just preview         # builds the frontend + starts the backend serving static on :8090
just urls
```

## Local dev stack: Keycloak + Postgres

`compose.dev.yaml` starts two services for local development:

- **Keycloak** (port 8082) - OIDC provider with the `waggle-dev` realm
  preloaded. Replaces the external ZAD Keycloak so you can work offline.
- **Postgres 17** (port 5432) - the same engine that runs on ZAD. Required: the
  backend has no fallback database and will not start without
  `WAGGLE_DATABASE_URL`.

We use **podman compose** (same compose spec as docker, no daemon required).
`docker compose` works too.

```bash
# Start the whole stack (Keycloak + Postgres)
podman compose -f compose.dev.yaml up -d

# Or just Postgres (needed to start the backend or run the tests)
podman compose -f compose.dev.yaml up -d postgres

# By default Keycloak binds to localhost:8082 and Postgres to localhost:5432.
# Different host or port? Set KC_HOSTNAME, KC_PORT or PG_PORT as shell env vars.
# The dev realm uses wildcard redirect URIs, so extra hosts work without
# changing the realm; KC_HOSTNAME only steers the issuer claim in tokens.
KC_PORT=8085 PG_PORT=15432 podman compose -f compose.dev.yaml up -d
```

Running the backend against Postgres:

```env
# In backend/.env
WAGGLE_DATABASE_URL=postgresql+asyncpg://waggle:waggle@localhost:5432/waggle
```

Alembic applies the schema automatically on first startup (see
`backend/alembic/`).

Keycloak is available once its healthcheck passes (~30-60 sec):

| URL (default) | Description |
|-----|--------------|
| `http://localhost:8082/admin/master/console/` | Realm admin (admin / admin) |
| `http://localhost:8082/realms/waggle-dev/.well-known/openid-configuration` | OIDC discovery endpoint |

**Test users** (both with password `welkom123`):
- `sam@example.com`
- `noor@example.com`

**Backend `.env` setup** (see also `backend/.env.example`):

```env
WAGGLE_OIDC_ISSUER=http://localhost:8082/realms/waggle-dev
WAGGLE_OIDC_CLIENT_ID=waggle
WAGGLE_OIDC_CLIENT_SECRET=dev-not-secret
WAGGLE_PUBLIC_HOST=http://localhost:5173
WAGGLE_DEV_SYNTHETIC_AUTH=0
```

Verification once Keycloak has started:

```bash
curl -sf http://localhost:8082/realms/waggle-dev/.well-known/openid-configuration \
  | python3 -c "import json,sys; d=json.load(sys.stdin); print(d['issuer']); print(d['token_endpoint'])"
# Expected:
# http://localhost:8082/realms/waggle-dev
# http://localhost:8082/realms/waggle-dev/protocol/openid-connect/token
```

Stopping:
```bash
podman compose -f compose.dev.yaml down
```

## Connecting a Mattermost token

Waggle needs a Mattermost token. There are two routes, depending on how your
Mattermost instance is configured.

Search needs Mattermost 6.2 or newer: it searches all teams at once (a route
from 6.1) and first reads your channel memberships (a route from 6.2, which the
Postvak needs too). It was developed and measured against 12.2.1.

### Route A - Personal access token (preferred)

Works when the Mattermost administrator has enabled personal access tokens.

1. Log in to your Mattermost environment in the browser.
2. Click your profile picture in the top left and choose **Profile**.
3. Open the **Security** tab (in older versions: _Account Settings → Security_).
4. Scroll to **Personal Access Tokens** and click **Create**.
5. Give the token a name (e.g. `Waggle`) and click **Create**.
6. Copy the **Access Token** that is shown (not the Token ID).
7. Paste the token into Waggle (Instellingen → Mattermost) and save.

### Route B - Browser session cookie

Works on instances where personal access tokens are disabled (among them the
Digilab instance).

1. Log in to Mattermost in your browser.
2. Open the developer tools (F12 or Ctrl/⌘+Shift+I).
3. Go to **Application** (Chrome/Edge) or **Storage** (Firefox) → **Cookies**
   and select your Mattermost domain.
4. Find the `MMAUTHTOKEN` cookie and copy its value.
5. Paste that value into the Token field in Waggle.

The session token expires when you log out of Mattermost or when the session
ends; you have to fetch it again after that.

Tokens are stored encrypted (Fernet, HKDF-derived key).

## Tests

```bash
cd backend && uv run pytest -x -q     # backend pytest (needs Postgres)
cd frontend && npm run typecheck      # frontend typecheck
cd frontend && npm run build          # frontend build (runs typecheck first)
```

`npm run typecheck` is `vue-tsc`. Do not substitute `npx tsc --noEmit`: plain
`tsc` does not look inside `.vue` templates, so it reports success on an invalid
component prop.

Through the justfile:
```bash
just test       # backend pytest + frontend build
```

## Building a preview

```bash
just preview     # builds the frontend + starts the backend serving static on :8090
```

Requires `WAGGLE_SECRET_KEY` in `.env` or the environment.

## Deploy

For the ZAD deployment (`waggle.rijksapp.nl`), see
[`docs/deployment.md`](docs/deployment.md). Platform findings and open questions
are in [`docs/zad-platform.md`](docs/zad-platform.md); what Waggle stores about
whom, for a processing register or DPIA, is in
[`docs/privacy.md`](docs/privacy.md); decisions that are
expensive to reverse are recorded in [`docs/wdr/`](docs/wdr/README.md).

## Licence

Open source under the [EUPL-1.2](LICENSE). See [`publiccode.yml`](publiccode.yml)
for machine-readable metadata.

Developed and maintained by Robbert Bos (<robbert.bos@rijksoverheid.nl>) - see
the disclaimer at the top of this file for context.
