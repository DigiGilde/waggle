# Waggle — project-instructies voor Claude

Waggle is een Mattermost-centric "persoonlijk command-centrum" dat saved
Mattermost-berichten bundelt op een Focus-view + leeslijst. Publieke v1 is
**Mattermost-only** - GitHub-integratie is verwijderd tot we het opnieuw
testen.

Frontend = Vue 3.5 (Composition API + `<script setup>`) + Vite + TypeScript +
TanStack Vue Query + NLDD design-system (Lit web-components).
Backend = Python 3.13 + FastAPI + SQLAlchemy-async + Alembic.
SQLite is de dev-default; Postgres is het productie-target (ZAD) en draait
via `compose.dev.yaml` voor lokale productie-paritaire tests.

## Quick start

```bash
# Dev (live-reload)
cd backend && uv sync && uv run uvicorn waggle.main:app --reload --port 8000
cd frontend && npm install && npm run dev   # :5173

# Preview (zoals prod, gebundeld op :8090)
just preview

# Tests
just test                                   # backend + frontend build
cd backend && uv run pytest -x -q           # alleen backend, stop-bij-eerste-fout
# (just test-backend gebruikt -n auto voor parallelle uitvoering)

# Lint
just lint                                   # ruff check + format check + eslint
```

Eerstmaligheid: `uv run waggle generate-secrets` + `uv run waggle set-password`
en beide waardes naar `.env`.

## Code-patronen

### Collapsible-headers / inklapbare secties

Consistent over de hele app: gebruik `<nldd-icon name="chevron-right-small">`
(dicht) en `<nldd-icon name="chevron-down-small">` (open) voorafgaand aan de
label-tekst. Voorbeelden:

- `SortableSection.vue` - Focus- en ReadingList-secties met collapse + drag.
- `AccountPanel.vue` - "Hoe kom ik aan een Mattermost-token?"

Gebruik **geen** native `<details>`/`<summary>` of custom triangles (`>`/`v`):
- `<button>` + `:aria-expanded` + state-toggle
- `<nldd-icon name="chevron-right-small" size="sm">` dicht,
  `<nldd-icon name="chevron-down-small" size="sm">` open
- Caret krijgt typisch `color: var(--semantics-content-secondary-color)`

### Emoji vs icons

Alle UI-icons zijn `<nldd-icon>` (NLDD icon-set; geen Lucide - dat is geen
dependency). Geen emoji meer voor semantische UI-indicators
(🚧/💤/📖). Uitzondering: puur decoratief in knop-labels mag (bv. "📋 Zet op
takenlijst").

### Markdown-rendering

Alle Mattermost-berichten die we tonen gaan door `renderSafeMarkdown()` uit
`frontend/src/lib/markdown.ts`. Die combineert:
- `node-emoji` voor shortcodes (`:see_no_evil:` → 🙈)
- `marked` voor markdown → HTML
- `DOMPurify` voor sanitization
- `afterSanitizeAttributes`-hook zet `target="_blank"` + `rel="noopener"` op alle `<a>`

### Typografie - geen em-dash

Gebruik in alle gegenereerde tekst (UI-strings, PR-beschrijvingen, code-comments,
commit-messages, issue-bodies) een **ASCII-hyphen `-`**, niet een em-dash `—`
of en-dash `–`. Geldt voor zowel Dutch UI-tekst als English code-comments.

### Code-comments: kort, Engels, alleen indien nodig

Comments in het Engels, kort, en alleen waar ze iets toevoegen dat de code
zelf niet vertelt (een waarom, een gotcha, een niet-voor-de-hand-liggende
constraint). Geen meerregelige rationale-blokken, geen comment die de regel
eronder herhaalt. Twijfel je of een comment nodig is? Laat 'm weg.

### Font-size: default base, niet sm

**Bodytekst krijgt geen `font-size: var(--text-sm)`.** Ergonomie + lezbaarheid:
default is base. Alleen kies kleiner waar je expliciet meta-info, helpteksten
of sub-labels rendert (bv. timestamps, "veld optioneel"-hints, kleine status-
indicators in een card-corner). Disclaimer-paragrafen, lopende uitleg-tekst,
form-labels en knoppen blijven base. Twijfelgeval: laat de stylesheet de
default doen (geen `font-size`-rule).

`--text-sm` is bewust 14px; gebruik 'm spaarzaam. Voor de meeste content
geldt: leesbaarheid > compactheid.

### Keyboard navigation

Composables in `frontend/src/composables/`:
- `useSlashFocus(ref)` - globale `/`-shortcut naar zoekbalk
- `useCardKeyboardNav({ containerRef, getGroups })` - pijltjes binnen
  sectie, Tab direct naar volgende sectie (niet volgende kaart)

Kaarten krijgen `data-card-id` + `tabindex="0"` + `role="article"` (of
`role="button"` bij kaarten die een modal openen).

### NLDD-componenten (voorkeur boven custom CSS)

- **`<nldd-title size="N">`** voor headings. `size="4"` voor sectie-titels,
  `size="5"` voor paneel-titels (kleinere nummer = grotere font). Plaats
  een `<h2>`/`<h3>` in de default-slot voor accessibility-niveau; gebruik
  `slot="subtitle"` voor metadata en `slot="actions"` voor knoppen of tags
  rechts.
- **`<nldd-card>`** voor visueel afgebakende blokken. Heeft GEEN interne
  padding ("delegated to children"); zet padding op een wrapper-div binnen
  de card. Default `--components-card-corner-radius` = 0; override lokaal
  via `--components-card-corner-radius: var(--primitives-corner-radius-md)`.
- **`<nldd-button-group orientation="horizontal">`** voor knop-rijen.
  Vervangt eigen `.actions`-div met flex+gap; regelt natural-width en wrap.
- **`<nldd-button>` rendert tekst via `text`-attribute, niet via slot-content**.
  `<nldd-button>Foo</nldd-button>` toont een lege knop. Gebruik
  `<nldd-button text="Foo" />` of `:text="..."` voor reactive content
  (bv. loading-states: `:text="pending ? 'Bezig...' : 'Versturen'"`).
- **NLDD's content-color is `oklch(0.348 0.02 257.4)`, NIET pure zwart**.
  Variabele: `var(--semantics-content-color)`. Browser-default `<p>` valt
  naar `rgb(0,0,0)` als je geen color-regel hebt - dat is donkerder dan
  alle NLDD-componenten en valt visueel uit de toon (heading, checkbox-
  labels, form-labels gebruiken allemaal de NLDD-color). Bij overschrijven
  van NLDD-conforme tekst altijd expliciet `color:
  var(--semantics-content-color)` zetten, niet de regel weglaten. Voor
  metadata/helptekst: `--semantics-content-secondary-color` (lichter).
- **`<nldd-button variant="...">` accepteert alleen deze waardes**:
  `primary | secondary | destructive | accent-filled |
  accent-transparent | neutral-tinted | neutral-base | neutral-transparent |
  critical-tinted | critical-transparent | inherit-filled | inherit-tinted`.
  (`accent-outlined` is in NLDD 0.8.43 verwijderd; `critical-transparent`
  is toen toegevoegd; `neutral-base` (low-emphasis) is in 0.8.57 toegevoegd
  en `inherit-filled`/`inherit-tinted` (kleuren afgeleid van currentColor,
  voor knoppen op gekleurde vlakken) in 0.8.58.)
  Voor een rode danger-knop: `variant="destructive"` (solid) of
  `variant="critical-tinted"` (zacht). **`variant="critical"` bestaat NIET
  bij `<nldd-button>`** (op `<nldd-tag>` heet het kleur-attribuut sinds
  0.8.43 `color`, zie hieronder) - en NLDD faalt silent:
  geen warning, geen visuele fallback, de knop rendert als platte zwarte
  tekst zonder achtergrond. Bij twijfel: check de
  `dist/components/actions/button/button.d.ts` JSDoc in `node_modules`.
- **`<nldd-tag color="success|critical|warning|neutral">`** voor
  status-pills, niet eigen span+CSS. Het attribuut heet `color` sinds
  NLDD 0.8.43 (was `variant`); daarnaast zijn 19 rijkskleuren beschikbaar
  voor categorische data (bv. `color="mintgroen"`, `color="paars"`).
- **`<nldd-spacer size="N">`** voor expliciete tussenruimte; sizes 2-96.
- **`supporting-label`-attribuut op `<nldd-form-field>`** voor helptekst
  onder een label - geen losse `<p>`-paragraaf eronder.
- **slot-syntax**: `<h2 slot="header">` op kinderen van NLDD-componenten
  is correct HTML5 (Lit web-components). Vue's `vue/no-deprecated-slot-attribute`
  is uitgezet voor `nldd-*` parents in `eslint.config.js`.

Layout-helpers in custom-CSS waar NLDD geen primitive heeft:
- "padding + flex-column + gap binnen een card" → eenmalige rule
  `.body nldd-card > *` in de page (bv. `Settings.vue`) i.p.v. per-panel
  `.panel`-klasse. Selecteert het slotted kind van elke card.

## Mattermost-authenticatie

Twee token-routes: persoonlijke toegangstokens (MM admin moet dit aanzetten)
of `MMAUTHTOKEN` sessie-cookie (werkt altijd, vervalt bij uitloggen).
Backend versleutelt en slaat op als Bearer-token; zie README voor gebruikersinstructies.

### Lokaal met meerdere users testen

De dev-Keycloak (`compose.dev.yaml` realm `waggle-dev`) heeft twee pre-seeded
gebruikers: `sam@example.com` en `noor@example.com`, beide wachtwoord `welkom123`.
Voor multi-user-flows: open een browser-profiel of incognito-tab per gebruiker zodat
de SSO-cookies gescheiden blijven.

Een derde user toevoegen kan via `containers/compose-dev-keycloak.json` (daarna
`podman compose -f compose.dev.yaml down -v && up -d` voor reset) of via de
Keycloak admin console op `:8082/admin` (admin/admin).

## Frontend-structuur

```
frontend/src/
├── App.vue                  # Mount van RouterView + ToastContainer + MmStatusBanner
├── routes/                  # Top-level pages (Focus, ReadingList, Settings, Login)
├── components/
│   ├── MmStatusBanner.vue   # App-wide token-status waarschuwing op Focus + ReadingList
│   ├── cards/               # Kaart-rendering, modal, thread-view, helpers
│   ├── attachments/         # AttachmentPreview, DraftBadge
│   ├── composer/            # MarkdownEditor, ReplyComposer, EmojiPicker, ReactionBar
│   ├── focus/               # Focus-view-specifieke onderdelen
│   ├── scheduling/          # SchedulePopover, QueuedSection, ScheduledStripModal
│   ├── sections/            # SortableSection, ProblemsSection
│   ├── toast/               # Toast, ToastContainer, useToast
│   ├── topnav/              # TopNav
│   ├── settings/            # AccountPanel, SyncPanel, PreferencesPanel, ExportPanel, ImportPanel, RecoveryKeyModal
│   └── nldd/                # Gedeelde NLDD-wrappers
├── api/                     # TanStack Vue Query hooks + fetch-client
├── lib/                     # Framework-agnostische logic (markdown, focusSections, mmLinks, ...)
├── composables/             # Reactive helpers (useSlashFocus, useCardKeyboardNav, useFocusTrap, ...)
├── stores/                  # Module-level ref-state (focusSections.ts, theme.ts)
└── types/api.ts             # Shared type defs (Card, ThreadMessage, etc.)
```

## Backend-structuur

Python 3.13 + FastAPI + SQLAlchemy-async + Alembic. Schema via Alembic-revisions
in `backend/alembic/versions/`; `sync_runner._ensure_schema()` past `upgrade head`
toe in de FastAPI-lifespan en bootstrapt de synthetic dev-user als
`WAGGLE_DEV_SYNTHETIC_AUTH=1`. Werkt op zowel SQLite als Postgres.

- `waggle/api/` — FastAPI routers
- `waggle/integrations/mattermost.py` — MM-client
- `waggle/services/` — sync_service, card_service, account_service, settings_service,
  outgoing_post_service, outgoing_files, cleanup_runner, scheduled_runner
- `waggle/models/` — SQLAlchemy models
- `waggle/schemas/` — Pydantic request/response schemas (account, card, outgoing_post, settings)
- `backend/devtools/dev_seed.py` — dev-only seed, BEWUST buiten het `waggle`-
  pakket (gaat niet mee in de prod-image; niet geimporteerd door app-code)

## Git- en PR-conventies

- **PR-titels**: gewone beschrijvende namen, géén conventional-commits
  prefix (`feat:`, `fix:`, etc.). Geen library, geen semver-automation,
  geen changelog-tooling — een prefix voegt niks toe en is misleidend
  als één PR meerdere typen wijzigingen bundelt.
  - Wel: `Security hardening — review N1-N4 + downloadbare bijlagen`
  - Niet: `feat: security hardening …`
- **Commit-messages**: conventional-prefixes mogen wél (zie `git log`),
  maar zijn niet verplicht. Maak één commit per logische wijziging.
- **CHANGELOG.md bijwerken**: er is een handmatig onderhouden `CHANGELOG.md`
  (geen tooling, geen semver-automation). Noemenswaardige wijzigingen komen
  onder `## Unreleased` in de passende subsectie - "Onder de motorkap" voor
  CI/security/deps/infra, een eigen `### kop` voor gebruiker-zichtbare features.
  Werk 'm bij in dezelfde PR als de wijziging. `git log` blijft leidend voor
  fijnmazige historie; de CHANGELOG is de leesbare samenvatting.
- **Kort en bondig**: release-notes/CHANGELOG-entries zijn beknopt - per bullet
  het wat + kort waarom, ~1-2 regels. Geen uitweiding, herhaling of
  implementatiedetail (dat hoort in `git log` / de PR-beschrijving). Liever één
  scherpe bullet dan drie uitleggende.

## Changelog & releases

- `CHANGELOG.md` gebruikt versie-headers `## [vJJJJ.M.D]` (plus `## [Unreleased]`)
  met reference-links onderaan naar de release-pagina's. Behoud dat format -
  een release-workflow matcht er exact op.
- Bij een CalVer-tag-push maakt de `release`-job in
  `.forgejo/workflows/release-and-deploy.yaml` automatisch een Forgejo-release met
  de notes uit de bijbehorende `## [<tag>]`-sectie; de stap **faalt als die sectie
  ontbreekt of leeg is** (en blokkeert daarmee de deploy). Helper-scripts staan in
  `.forgejo/scripts/` en worden in CI getest via de `release-scripts`-job. Token = `forgejo.token`
  (gedocumenteerde Forgejo-context), geen handmatig token.
- Het release-ritueel (Unreleased -> dated header vóór taggen) en de
  twee-remotes-push staan in `docs/deployment.md`.

## Historische context

Architecturale besluiten en review-context staan in PR-beschrijvingen en
commit-messages - `git log` is leidend. Kernregels die uit reviews zijn
overgebleven:

- **Source-side completion**: bron is leidend voor "klaar". Externe MM-unsave
  -> kaart auto-voltooid; kaart-naar-voltooid -> automatische MM-unsave (met
  retry/backoff in `sync_service._run_cleanup_queue`).
- **Multi-tenant data-laag**: alle tenant-tabellen (`cards`,
  `connected_accounts`, `settings`, `sync_logs`, `outgoing_posts`,
  `audit_events`) hebben een `user_id`-FK; queries gaan altijd via
  `Depends(require_user)` zodat cross-user-leaks niet mogelijk zijn.
- **OIDC-login via Keycloak**: server-side code-flow met PKCE +
  confidential client (zie `integrations/oidc.py` en `services/auth_service.py`).
  Refresh-tokens encrypted at-rest in `oidc_sessions` (HKDF-domein
  `waggle-oidc-refresh-v1`).

## Security-primitieven (verplichte patronen)

### HKDF-domain-separation

`WAGGLE_SECRET_KEY` wordt nooit direct gebruikt. Elk crypto-domein krijgt
een eigen HKDF-afgeleide key via een domein-string. Bij toevoegen van een
nieuw domein (bv. een nieuwe token-soort of signing-use-case): gebruik een
**nieuwe versioned string** (`waggle-<domain>-v1`), nooit een bestaande
herbruiken. Voorkomt dat compromitteren van één sleutel het andere domein
ook kwetsbaar maakt.

Bestaande domeinen (zie `backend/waggle/crypto.py`):
- `waggle-fernet-v1` — token-encryptie at rest (Mattermost-tokens)
- `waggle-cookie-v1` — signed session-cookie (itsdangerous)

### Cookie security env-afhankelijk

`cookie.Secure=False` in dev zodat login via HTTP werkt (geen HTTPS nodig
op localhost). In productie (`WAGGLE_ENVIRONMENT=production`) wordt Secure
automatisch true. `HttpOnly` en `SameSite=Lax` staan altijd aan.

### CSRF via Origin-header validatie

Alle muterende verbs (POST/PUT/PATCH/DELETE) checken `Origin` tegen
`WAGGLE_ALLOWED_ORIGINS`. Zie `backend/waggle/api/middleware.py`. Fetch-
calls in de frontend zetten automatisch `Origin`; CSRF via `<form>` of
`<img>` stuurt 'm ander. Bij uitbreiden van API-endpoints: de middleware
pakt nieuwe routes vanzelf mee — geen extra setup.

### Rate-limiting per-IP, niet globaal

`@limiter.limit("20/hour")` op `/api/auth/login` en vergelijkbare muterende
endpoints. Keyfunc default = remote IP. **Niet** `key_func=lambda: "global"`
gebruiken — dan lockt één gebruiker met foute IP-adres iedereen uit.

### bcrypt rounds: 14

`BCRYPT_ROUNDS = 14` in `backend/waggle/auth.py` — traag genoeg om brute-
force te blokkeren. Verhoog bij next-gen hardware; verlaag nooit onder 12.

## Dev/test-data (norm)

Testdata nooit via een dev-tak in een prod-endpoint. Twee toegestane routes:

- **Test-boundary-stubbing**: Playwright `page.route(...)` of FastAPI
  `dependency_overrides` voor unit/e2e-tests die geen echte data nodig
  hebben. Voorbeelden: `tests/e2e/mention-autocomplete.spec.ts`,
  `tests/e2e/long-message-thread-scroll.spec.ts`.
- **Dev-seed buiten het request-pad**: `just dev-seed` roept
  `uv run python -m devtools.dev_seed` aan (`backend/devtools/dev_seed.py`,
  bewust buiten het `waggle`-pakket zodat het niet in de prod-image zit).
  Wist en herseeft uitsluitend de synthetic dev-user; weigert bij
  `WAGGLE_ENVIRONMENT=production` of een niet-lokale database-URL. Draai
  het bij voorkeur tegen een wegwerp-DB (eigen `WAGGLE_DATA_DIR`), niet
  tegen je echte `backend/data/`, ook al raakt het alleen de
  synthetic-user-rijen.

De dev-login-knop op `Login.vue` is hiermee consistent: verschijnt alleen
als `GET /api/config` `dev_login_available: true` teruggeeft (afgeleid van
`settings.dev_synthetic_auth`, default `false` in prod). De backend-poort -
`POST /api/auth/login` - geeft 404 terug als de flag niet aan staat; de
knop is dus een inerte affordance in productie.

## Mattermost-API gotchas

- **Bulk-fetch format**: `POST /posts/ids` returnt een `PostList`:
  `{"order": [ids], "posts": {id: post}}`. Niet een platte list. Zie
  `MattermostClient.get_posts_bulk`.
- **Thread-fetch**: `GET /posts/{id}/thread` returnt idem een PostList met
  root + alle replies.
- **User-display-names**: `POST /users/ids` neemt een list IDs en returnt
  een dict. Gebruik voor thread-authors.
- **Unsave (cleanup)**: `POST /users/{user_id}/preferences/delete`. Retry
  met exponentiële backoff (2^attempts min, cap 240 min) en max 8
  pogingen. Zie `sync_service._run_cleanup_queue`.
- **Permalink -> app-URL**: vervang `https://host/team/pl/post_id` door
  `mattermost://host/team/pl/post_id` om de desktop-app te openen. Helpers
  `toMmUrl()` + `mmLinkScheme()` in `frontend/src/lib/mmLinks.ts`.

## OIDC gotchas

- **Backchannel-logout**: `POST /api/auth/backchannel-logout` (form-encoded,
  geen Origin-check - server-to-server Keycloak call). Valideert een
  `logout_token` JWT en verwijdert de bijbehorende `OidcSession` direct,
  zonder te wachten op de volgende frontend-poll. Implementatie:
  - Validatie via `validate_logout_token()` in `backend/waggle/integrations/oidc.py`
    (eigen regels vs. id_token: `events`-claim verplicht, `nonce` verboden,
    `iat` max 2 minuten oud, `jti` verplicht voor replay-protectie).
  - CSRF-bypass geconfigureerd in `CSRF_EXEMPT_PATHS` in `middleware.py`.
  - In-memory `jti`-cache (`_seen_jtis` in `auth.py`) met 5-minuten TTL
    (TODO: DB-backed voor multi-replica deploys).
  - `keycloak_sid`-kolom op `OidcSession` slaat de Keycloak-sessie-ID op
    voor exacte session-match bij logout.

## Schema-evolutie (Alembic)

Nieuwe kolom of tabel toevoegen:
1. Veld op het SQLAlchemy-model zetten in `backend/waggle/models/`
2. `cd backend && uv run alembic revision --autogenerate -m "korte beschrijving"`
3. Open de gegenereerde revision in `alembic/versions/<hash>_<slug>.py`,
   review wat autogen heeft gemaakt (en pas aan als nodig - bv. data-migraties)
4. Commit zowel de model-change als de revision
5. Bij volgende app-start past `_ensure_schema()` automatisch `upgrade head` toe

DB-portable conventies (waggle moet op SQLite én Postgres werken):
- `DateTime(timezone=True)` voor alle datetimes
- `JSON` voor JSON-kolommen (geen Postgres-`JSONB` in models)
- Partial indexes: zowel `sqlite_where=` als `postgresql_where=` opgeven
  (zie `models/outgoing_post.py`)
- Geen `PRAGMA`, geen SQLite-only `INSERT OR IGNORE`, geen `RETURNING`-tricks
  die per dialect verschillen
- CI draait beide backends parallel: `backend-test` (SQLite, in-memory,
  parallel met `-n auto`) en `backend-test-postgres` (Postgres 16, sequentieel)

Lokaal Postgres-test draaien:
```bash
podman compose -f compose.dev.yaml up -d postgres
WAGGLE_DATABASE_URL=postgresql+asyncpg://waggle:waggle@localhost:5432/waggle \
  uv run pytest
```

## DnD: position-renumbering

Posities zijn integers met gaps van 100 (`100, 200, 300, ...`). Bij drop
tussen twee kaarten: `floor((before + target) / 2)`. Bij **dichte posities**
(avg valt op before of target): fallback is `before + 1` voor descending
columns, `before - 1` voor ascending. `renumber_column_if_needed` in
`card_service` herverdeelt wanneer min-gap < 2 of spread > 1M.

## Testen

- `cd frontend && npx tsc --noEmit && npm run build`
- `cd backend && uv run pytest -x -q`
- `just test` doet beide via de Justfile
- `just coverage` voor backend (term/html/xml) + frontend (text/html/lcov/json-summary). Rapporten in `backend/htmlcov/` en `frontend/coverage/`.
- CI: `.forgejo/workflows/ci.yml` draait tsc+build+pytest op elke push/PR

## Gotchas (session-learnings)

- **CSS-modules spec-order**: een `@media`-regel *voor* een generic `.foo`
  rule in hetzelfde stylesheet verliest bij gelijke specificiteit door
  source-order. Fix: hogere specificiteit (`.parent .foo`) binnen de
  media-query. Voorbeeld: `.modal .body` in `CardDetailsModal.vue`.
- **NLDD web-components in Vitest**: `<nldd-radio-button-field>` en vrienden
  zijn Lit-elementen die in happy-dom niet boot-en. Test door rechtstreeks
  een `CustomEvent('change', { detail: { value/checked, ... } })` op de
  host-element te dispatchen - de Vue-listener pakt `detail` op.
- **NLDD web-components in Playwright**: `fill()` werkt niet op een
  custom-element host (bv. `<nldd-text-field>`). Pierce de shadow DOM via
  een chained locator: `page.locator('#id').locator('input').fill('...')`.
  De interne native `<input>` ontvangt het input-event; NLDD re-emitteert
  de waarde naar de Vue-handler.
- **Tiptap-editor via Vue-props = `toRaw()`**: een `Editor` die als prop (of
  via reactieve state) een child-component in gaat, wordt door Vue geproxied;
  ProseMirror-commando's erop gooien `RangeError: Applying a mismatched
  transaction` (proxy maakt nieuwe identiteiten voor state-objecten). Bewaar 'm
  in een `shallowRef` en `toRaw(props.editor)` vóór elke `.chain()`/`.isActive`/
  `.on()`-aanroep. Zie `FormatToolbar.vue` / `LinkBar.vue`.
- **Tiptap input-rules in Vitest**: `editor.commands.insertContent('...')` vuurt
  geen input-rules. Simuleer echt typen door per teken
  `view.someProp('handleTextInput', fn => fn(view, from, to, ch, deflt))` aan te
  roepen (zie `kaomoji.integration.test.ts` / `markdownLink.test.ts`).
- **Preview-backend herstart**: de `:8090`-preview draait zonder
  `--reload`. Bij backend-code-wijzigingen expliciet killen + opnieuw
  starten, anders zie je `{"error":"not found"}` op nieuwe endpoints.
- **Frontend-bundle-cache**: na `npm run build` cacht de browser de oude
  `index.html` met oude bundle-hashes. Hard-refresh (Ctrl/Cmd+Shift+R) of
  DevTools -> Network -> "Disable cache" om nieuwe build echt te zien.
- **Forgejo-runner label**: gebruik `runs-on: ubuntu-latest` (matcht de
  runner), niet `docker` - dan blijft de job eeuwig op `waiting`.
- **Lokaal login-testen**: `.venv/bin/python -c "from waggle.auth import
  hash_password; print(hash_password('pw'))"` -> resulterende hash als
  `WAGGLE_PASSWORD_HASH` env-var zetten bij preview-start.
- **Sticky element onder scroll-container-padding**: `top: 0` sticky
  laat een sliver door als de scroll-container `padding-top` heeft.
  Verplaats de padding naar het inner list-element (zie `ThreadView`).
- **E2E-tests gebruiken poort 18190**, instelbaar via `WAGGLE_E2E_PORT`.
  Niet 8090 - die conflicteert met preview/dev. Zie
  `frontend/playwright.config.ts` + `tests/e2e/fixtures/start-stack.sh`.

## Openstaande aandachtspunten

Zie de [Forgejo issues](https://code.overheid.nl/robbertbos/waggle/issues)
voor de getrackte v1.x-backlog — sync-flow-edge-cases (B3–B6),
security-hardening (L2, L8), ontbrekende tests, Alembic-migraties,
bundle-size-optimalisatie en deploy-artefacten.

## Niet in scope voor v1

- GitHub-integratie (verwijderd, komt later terug)
- RSS-feeds (datamodel is voorbereid via `status='reading_list'`)
- Realtime updates via websocket
