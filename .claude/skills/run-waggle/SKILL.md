---
name: run-waggle
description: Use when you need to actually run Waggle and look at it - starting the preview, driving the UI, taking screenshots, or verifying a frontend change in the real app. Covers the preview stack (built frontend + backend on one port) with dev-seed test data, and the worktree/port pitfalls that silently make you look at the wrong build.
---

# Running Waggle with test data

Goal: see the app for real, with realistic data, without touching your own
`backend/data/` and without breaking a preview another worktree is running.

The preview is: frontend built into `frontend/dist`, backend serving those
static files plus the API on a single port. No `--reload`.

## The trap that will bite you once

`just preview` hardcodes port 8090. Run it from a git worktree and there is a
good chance another session already has a Waggle preview on 8090 - or on the
port you assumed was free. Uvicorn then fails to bind and exits, but `curl`
still returns 200: from the *other* server. You screenshot a build without your
changes and conclude your code does not work.

**So: pick a free port AND verify that the served bundle hash matches the one
in your own `dist/`.** That check is the only thing that catches this.

## Recipe

Run everything from the worktree root. A fresh worktree has no `node_modules`,
no `.venv` and no `.env`.

### 1. Dependencies + secret

```bash
cd frontend && npm install          # missing in a fresh worktree
cd ../backend && uv sync
uv run waggle generate-secrets      # prints WAGGLE_SECRET_KEY=...
```

`npm install` may rewrite `frontend/package-lock.json`. Check `git status`
afterwards and revert that drift if you did not intend it.

### 2. Throwaway data dir + throwaway database + env

The seed wipes and rewrites data, so give it a store you can throw away: never
`backend/data/`, and not the shared dev `waggle` database either - another
worktree may be using it. Set one env block and reuse it:

```bash
export SP=/tmp/waggle-preview            # or your scratchpad
mkdir -p "$SP/waggle-data"
export WAGGLE_SECRET_KEY=<from step 1>
export WAGGLE_ENVIRONMENT=development
export WAGGLE_DEV_SYNTHETIC_AUTH=1       # enables the dev-login button
export WAGGLE_DEV_MM_MOCK=1              # message bodies; without it every card is empty
export WAGGLE_DATA_DIR="$SP/waggle-data"
export PREVIEW_DB=waggle_preview_$$
export WAGGLE_DATABASE_URL="postgresql+asyncpg://waggle:waggle@localhost:5432/$PREVIEW_DB"
```

Requires the dev compose stack's Postgres to be running:
`podman compose -f compose.dev.yaml up -d postgres`. Create the throwaway
database once:

```bash
podman exec -e PGUSER=waggle -e PGPASSWORD=waggle waggle-postgres-dev \
  psql -d postgres -c "CREATE DATABASE $PREVIEW_DB OWNER waggle;"
```

### 3. Schema, then seed - in that order

`dev_seed` does not create the schema; `_ensure_schema()` does, and it only
runs in the FastAPI lifespan. Against a fresh DB you therefore get
`relation "users" does not exist`. Run the migrations first:

```bash
cd backend
uv run alembic upgrade head
uv run python -m devtools.dev_seed
```

The seed gives you three dev users: **Sam** (many cards, 2 servers), **Noor**
(few), **Alex** (empty). Switch between them via the dev corner button in
the bottom right of the UI (person-with-gear icon; it also holds
"Onboarding opnieuw").

**The seed writes refs, not messages.** Since cards went refs-only, a card
stores `post_id` and `channel_id`; the body, author, reactions and attachments
come live from `POST /api/mm/cards/content`. So the seed alone gives you cards
that say "Bericht kan niet worden geladen" under a red banner, and a channel
window that will not open - that is a missing Mattermost, not a broken build.

`WAGGLE_DEV_MM_MOCK=1` (above) fills that in with
`devtools/mattermost_dev.py`: several authors, threads with replies, emoji
reactions and file attachments. `main.py` vetoes the flag when
`WAGGLE_ENVIRONMENT=production`, the same way it does synthetic auth.

Its limits, so you do not chase them: file *contents* are not served, so an
image attachment renders as a broken `schema.png`, and posted-at timestamps sit
in the past (June 2025), which the rows show as "14 maanden geleden".

### 4. Build, then start

Build *after* your code change, or you will serve a stale bundle.

```bash
cd frontend && VITE_DEV_LOGIN=1 npm run build
```

Pick a provably free port and start detached (`nohup` + `disown`; without it
uvicorn dies when the tool call ends):

```bash
for p in 8123 8124 8125 8126; do lsof -ti:$p >/dev/null 2>&1 || { PORT=$p; break; }; done
cd backend
env WAGGLE_ALLOWED_ORIGINS="http://localhost:$PORT,http://127.0.0.1:$PORT" \
    WAGGLE_STATIC_DIR="$PWD/../frontend/dist" \
    nohup uv run uvicorn waggle.main:app --host 127.0.0.1 --port $PORT > "$SP/preview.log" 2>&1 &
disown
```

`WAGGLE_ALLOWED_ORIGINS` must contain your port, otherwise the CSRF middleware
rejects every POST/PATCH.

### 5. Verify it is *your* build

Do not skip this.

```bash
sleep 6
echo "served: $(curl -s http://127.0.0.1:$PORT/ | grep -o '/assets/index-[A-Za-z0-9_-]*\.js' | head -1)"
ls frontend/dist/assets/ | grep '^index-.*\.js$'
```

If those differ, another server owns your port. Find it with
`ps eww -p $(lsof -ti:$PORT) | tr ' ' '\n' | grep WAGGLE_STATIC_DIR` - if that
points at another worktree, pick a different port. **Do not kill it**: it
belongs to someone else.

## Seeing load behaviour and latency

The mock answers in microseconds, so a loading state flashes past and a
per-call cost is invisible. Two knobs, for two different questions.

**To hold a loading state still** - route the response and delay it, the same
`page.route` pattern the e2e suite uses:

```js
await page.route('**/api/mm/cards/content', async (route) => {
  await page.waitForTimeout(8000);
  await route.continue();
});
```

DevTools works too: Network -> Throttling -> a custom profile with high
latency. Do *not* use "Offline" or "Block request URL" - those make the request
fail, so you get the error state, not the loading state.

**To give every Mattermost call a round-trip cost**, set
`WAGGLE_DEV_MM_MOCK_LATENCY_MS=60` on the backend. It applies to every
coroutine `DevMockMattermostClient` defines (wrapped on the class, so a new
mock method cannot be silently exempt).

Two traps when using this to measure:

- **Do not time a `fetch` from the page.** Every other request is slow too, and
  the browser's six-connections-per-host limit puts your fetch in the queue
  behind them: measured 8.4s in the browser for a request that took 260ms
  server-side. Time it with `curl` against the endpoint instead (dev-login
  gives you a cookie jar; the mutating call needs an `Origin` header).
- **`dev_seed` puts every card in one channel.** So the preview cannot show any
  per-channel N+1 at all, latency or not - one channel means there is no N to
  multiply. For that, benchmark the client directly with a synthetic membership
  set rather than trusting the preview.

## Driving it with Playwright

The Chrome extension is often not connected; the Playwright MCP works.

- Log in: `button:has-text("synthetic dev-user")` on `/inloggen`.
- Screenshots must land inside the worktree, e.g. `.playwright-mcp/x.png`
  (gitignored). An absolute path outside the repo is rejected.
- Sam gets an **onboarding overlay** over the first page. Dismiss it with
  `button[aria-label="Sluit"] >> nth=0`.
- Sections are long. To get all section headers (and their icons) in one shot,
  click the headers to collapse them - then they stack up.

## Cleanup

```bash
kill $(lsof -ti:$PORT)
rm -rf "$SP/waggle-data"
podman exec -e PGUSER=waggle -e PGPASSWORD=waggle waggle-postgres-dev \
  psql -d postgres -c "DROP DATABASE IF EXISTS $PREVIEW_DB WITH (FORCE);"
```
