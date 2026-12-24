# Waggle - project instructions for Claude

Waggle is a Mattermost-centric "personal command centre" that bundles saved
Mattermost messages into a Focus view + reading list. The public v1 is
**Mattermost-only** - the GitHub integration was removed until we test it
again.

Frontend = Vue 3.5 (Composition API + `<script setup>`) + Vite + TypeScript +
TanStack Vue Query + the NLDD design system (Lit web components).
Backend = Python 3.15 + FastAPI + SQLAlchemy-async + Alembic.
Postgres is the only supported database, in dev and in production; it runs
via `compose.dev.yaml` for local development and testing.

## Language conventions

The split is **the product surface vs. everything around it**. The UI is Dutch;
every written artefact about the code is English, so the repo reads for
contributors who do not speak Dutch.

**English:**

- Commit messages, branch names, PR titles and descriptions.
- Code comments (already the rule; see below).
- Claude instructions: this file and everything under `.claude/skills/**`.
- `README.md`, `CHANGELOG.md`, `docs/**`, `CONTRIBUTING.md`, `SECURITY.md` and
  `CODE_OF_CONDUCT.md`.

**Dutch:**

- All UI strings, and the route paths that mirror them (`/leeslijst`,
  `/instellingen`, ...).
- When English prose quotes a UI string ("Doe nu", "Zet op takenlijst"), keep it
  in Dutch: it is the literal text in the code. The CHANGELOG does this a lot -
  its opening note says so.

## Quick start

```bash
# Dev (live reload)
cd backend && uv sync && uv run uvicorn waggle.main:app --reload --port 8000
cd frontend && npm install && npm run dev   # :5173

# Preview (production-like, bundled on :8090)
just preview

# Tests need Postgres running first: podman compose -f compose.dev.yaml up -d postgres
just test                                   # backend + frontend build
cd backend && uv run pytest -x -q           # backend only, stop at first failure
# (just test-backend uses -n auto for parallel runs)

# Lint
just lint                                   # ruff check + format check + eslint
```

First time: `uv run waggle generate-secrets`, then put `WAGGLE_SECRET_KEY` in
`.env`. Login is OIDC (dev Keycloak from `compose.dev.yaml`) or the dev-only
synthetic-auth fallback (`WAGGLE_DEV_SYNTHETIC_AUTH=1`); there is no password
auth and no `set-password` command.

## Code patterns

### Working with NLDD

**Search NLDD before you write a single line of CSS for a new UI element.** A
banner, a bar, a pill, a list row: look it up in the skill's `reference.md`
first, and only hand-build what NLDD has no component for. The beta bar was
first built as a styled `<p>` while `nldd-status-bar` already did exactly that.

Invoke the `nldd-design` skill before building UI. It carries the component reference,
the changelog and the design guidelines, all generated from the design system
itself. What follows here is only what the skill cannot know: Waggle's own
conventions, and the traps we hit in this codebase.

### Collapsible headers / sections

Consistent across the app: use `<nldd-icon icon="chevron-right-small">`
(closed) and `<nldd-icon icon="chevron-down-small">` (open) before the label
text. Examples:

- `SortableSection.vue` - Focus and ReadingList sections with collapse + drag.
- `AccountPanel.vue` - "Hoe kom ik aan een Mattermost-token?"

Do **not** use native `<details>`/`<summary>` or custom triangles (`>`/`v`):
- `<button>` + `:aria-expanded` + state toggle
- `<nldd-icon icon="chevron-right-small" size="16">` closed,
  `<nldd-icon icon="chevron-down-small" size="16">` open. The `size` is not
  decoration: leave it off and the caret fills the button (see "Icon sizes")
- The caret typically gets `color: var(--semantics-content-secondary-color)`

### Emoji vs icons

All UI icons are `<nldd-icon>` (the NLDD icon set; no Lucide - that is not a
dependency). No more emoji for semantic UI indicators (🚧/💤/📖). Exception:
purely decorative use in button labels is fine (e.g. "📋 Zet op takenlijst").

### Card icons come from one mapping

Every concept has exactly one icon, defined in `frontend/src/lib/cardIcons.ts`:
`STAGE_ICON` (where a card sits), `TRACK_ICON` (which list it lives in) and
`ACTION_ICON`. Never type an icon name straight into a section, a quick action,
a status button or a nav item: a section header and the button that sends a card
there must not be able to drift apart.

`ACTION_ICON` is deliberately separate from `STAGE_ICON`. "Voltooi" and "Markeer
als gelezen" are verbs and keep a check-mark, while the *state* they lead to is
an archive box - one flat map would promise "archive this" on the button.

Verify a new name against the NLDD icon registry
(`@nldd/design-system/dist/components/content/icon/icon-registry.js`). The `icon`
field is typed `string` and `<nldd-icon>` fails silently on an unknown name, so a
typo compiles and then renders an empty box. Registry-verified and in use:
`paper-plane`, `file-text`, `file-text-pencil`, `trash`.

### Icon sizes are NLDD's pixel scale, not t-shirt sizes

`<nldd-icon>` has a real `size` prop since 0.8.70, and it takes **pixel strings**:
`16 | 20 | 24 | 28 | 32 | 40 | 44 | 48 | 56 | 64 | 80 | 96`. There is deliberately
nothing below 16 - the scale is spacer-aligned.

**An icon next to text always needs an explicit `size`.** Without one it falls
back to `width: 100%` of its parent: measured on the section-header chevron, a
sizeless icon renders **300x300** in a 114px button. The default suits an icon
that owns a sized box of its own, not one sitting in a flex row beside a label.

Pick the step below the surrounding text, not the one above: `size="16"` next to
18px content, because the scale has no 18 and an icon reads best around cap
height rather than line height.

`size="sm"` and friends are **not** valid. They used to work only because
`base.css` carried a `nldd-icon[size="sm"] { width: 14px }` shim; that shim is
gone. `nldd-icon-button`/`nldd-button` are unaffected - those keep their own
`xs | sm | md | lg` scale.

### `nldd-activity-indicator` is a placeholder, not an icon

`size` sets the diameter of the circle; the **host** is
`display: flex; width: 100%; height: 100%; flex-grow: 1` and centres the circle
inside it. So in a flex row next to a label it eats every pixel of free space:
measured in the card modal, a `size="20"` indicator rendered **689px wide** in an
880px row, pushing "Omliggende berichten laden..." to the far right over two
lines. In an `inline-flex` chip the same element measures 52x**0** - an invisible
spinner that still widens the chip.

**A spinner with a label next to it is `show-text` + `text`, not a flex row you
build yourself.** The component then draws the circle with the label under it,
centred, as its own `role="status"` live region - which is why `Inbox.vue`,
`ReadingList.vue` and `OverzichtShell.vue` need no wrapper and no CSS. The label
wraps at 240px (`--_activity-indicator-max-width`), so keep the string short if you want one line.

Only when the label cannot come from the component (it sits in a chip, a button,
a table cell) does it need a box of its own: `flex: none` plus an explicit
`width`/`height`, as in `SaveStatus.vue`. There, add `timing="instant"` too - the
default holds the circle back 1000ms, which reads as a stutter beside text that
is already on screen.

A test asserting on the loading copy has to read the `text` attribute: the label
lives in the component, not in the DOM text (`loadingText()` in
`ChannelContextView.test.ts`).

### Template types catch invalid attribute values

`src/nldd-types.d.ts` imports `@nldd/design-system/vue`, NLDD's generated Vue
template types. An invalid `appearance`, `color`, `size` or `icon` value now
fails `npm run typecheck` instead of rendering silently wrong. A renamed
attribute does not: 0.8.93 to 0.8.99 turned `name` into `icon` on `nldd-icon`,
`variant` into `appearance` on the buttons and `label` into `accessible-label`
on `nldd-toolbar`, and typecheck stayed green on every leftover.
`src/nlddAttributes.test.ts` holds every attribute on an `nldd-*` element
against NLDD's `custom-elements.json`; an attribute NLDD reads without
declaring it goes in its allowlist, with the reason.

Two consequences when writing templates:
- **Numeric props need a binding.** `nldd-title` takes `heading-level: 1..6`, so
  write `:heading-level="4"`, not `heading-level="4"` (which passes the string
  `"4"`). Its `size` is a string since 0.22: `size="display-4"`. A title takes
  its size from its level, so `size` only goes where the look differs from it.
- **Do not annotate a helper's return as `string`** when it feeds an NLDD prop -
  let TypeScript infer the literal union, or the value stops type-checking.

Note the check only runs under `vue-tsc`: plain `npx tsc --noEmit` does not look
inside `.vue` templates and will report success regardless. Use
`npm run typecheck` (or `npm run build`, which runs it first).

### Markdown rendering

Markdown reaches the DOM through `<SafeMarkdown>` (`frontend/src/components/SafeMarkdown.vue`),
the only `v-html` in the app: `vue/no-v-html` is an error everywhere else, with
one per-file exception in `eslint.config.js`. Pass `mentions`/`account-id` for a
Mattermost message, and `:interactive-mentions="false"` when it sits inside a
button (a preview that opens its card). A template ref on it is the component;
`refElement()` (`lib/refElement.ts`) gets the element.

Underneath it is `renderSafeMarkdown()` from `frontend/src/lib/markdown.ts`. It combines:
- `node-emoji` for shortcodes (`:see_no_evil:` → 🙈)
- `marked` for markdown → HTML
- `DOMPurify` for sanitization
- an `afterSanitizeAttributes` hook that sets `target="_blank"` + `rel="noopener"` on every `<a>`

### Typography - no em dash

Use an **ASCII hyphen `-`** in all generated text (UI strings, PR descriptions,
code comments, commit messages, issue bodies), never an em dash `—` or en dash
`–`. This applies to Dutch UI text and English code comments alike.

### Labels and headers: normal case, no uppercase

UI labels and section headers use normal (sentence/title) case, never
`text-transform: uppercase`. This covers form-field labels (e.g. the compose
fields Server/Aan/Bericht) and section headers (e.g. "Antwoord in thread",
"Notities"). It keeps the app uniform - section headers used to be uppercase
while form fields were normal, which read as inconsistent. The only intentional
uppercase is avatar initials (two letters in a circle): that is data, not a
label.

### Code comments: short, English, only when needed

Comments in English, short, and only where they add something the code itself
does not say (a why, a gotcha, a non-obvious constraint). No multi-line
rationale blocks, no comment restating the line below it. Unsure whether a
comment is needed? Leave it out.

### Typography: Waggle has no type scale of its own

**Decided 2026-07-25 (#181). Sizes and line-heights come from NLDD.** The
`--text-*` and `--line-height-*` tokens are gone. Do not reintroduce a Waggle
scale, in tokens or as literals - a second scale drifts from the first, and this
one did: it agreed with NLDD's on two of its seven steps and diverged above 18px.

Three tiers, each one a choice NLDD already makes:

| Tier | How you write it | Renders | NLDD does this itself in |
|---|---|---|---|
| **Content** | *no `font-size` rule* | 18px / 1.5 | `nldd-rich-text` |
| **Compact control surfaces** | `font: var(--primitives-font-body-sm-regular-flat)` | 16px / 1.125 | `input-fields-sm`, `size="sm"` |
| **Meta** | `var(--primitives-font-size-80)` | 14.2px | `figcaption` |
| **Meta, second step** | `var(--primitives-font-size-70)` | 12.6px | `body-xxs` |

**Content is the default and needs no rule.** Message bodies, disclaimer
paragraphs, running explanatory text, form labels and buttons all inherit. The
correct code is the absence of code.

**Compact control surfaces are the exception, not a general "UI is smaller"
rule.** It means a floating panel that is not part of the page flow: the plan
and snooze popover, the emoji picker, the @-mention autocomplete, the link bar.
A settings panel is not one of these; nor is a card. If you are reaching for
16px on something that sits in the page, you want content.

**Meta is for text that labels other text**: timestamps, counts, channel and
author names, file sub-labels. Not for anything the user reads as a sentence.

Headings still use raw size primitives in a few places; `nldd-title` is the
intended home for them.

#### Two rules that look deletable and are not

`base.css` sets the document font:

```css
body { font: var(--primitives-font-body-md-regular-snug); }
```

This is the only thing putting the app on 18px. Since 0.8.75 NLDD *does* ship
document typography, in `document-reset.css` - but it is scoped to
`html:has(nldd-shell) body`, and Waggle does not use that shell. So the rule
never matches here and `base.css` is still carrying it alone. Delete this line
and every "no font-size rule" element falls back to the UA default (measured on
the built bundle: Times at 16px, line-height normal).

Note the preset is `-snug` (1.5), not `-flat` (1.125): flat is NLDD's
single-line input-field preset, and it was on the whole document until #181.

Inline code takes NLDD's own size, `--semantics-code-inline-font-size` (0.85em,
what `rich-text.css` uses too). Monospace faces carry a larger x-height and a
wider advance at the same nominal size, so at 1em they read as bigger than the
prose around them. `em`, not px, so it tracks whatever it sits in.

#### The font-family override is a licence control, not a style choice

`tokens.css` sets the root of the family chain by hand:

```css
--primitives-font-family-sans-serif: system-ui, sans-serif;
```

NLDD's own value is `RijksSans, 'NLDD Inter', system-ui, sans-serif`. Waggle may not use
RijksSans (NOTICES.md in the design system restricts it to Rijksoverheid
publications and work commissioned by it). Two independent layers keep it out,
and both are needed:

- **This token override** covers `vite dev`, where the build plugin does not run.
- **`fontTuningPlugin`** (`vite.config.ts`) strips the `@font-face` rules and
  deletes the woff2 assets from the bundle, which is what stops us
  *redistributing* the files in the container image. It runs in `generateBundle`,
  a build-only hook, and errors if a RijksSans face survives the strip.

Do not "simplify" this by deleting the override: the stack then starts with
RijksSans again and dev renders in it. Switching to
`@nldd/design-system/styles/system-font` (an alias of `styles/open-font`) is no
gain either: it leaves RijksSans out, but bundles Inter, about 276 kB of fonts
the `system-ui` stack never uses.

Until 0.8.74 this was written as `var(--primitives-font-family-sans-serif-fallback)`.
0.8.75 removed every `-fallback` token, which silently collapsed the whole chain
(see the NLDD-bump note below).

### Keyboard navigation

Composables in `frontend/src/composables/`:
- `useSlashFocus(ref)` - global `/` shortcut to the search bar
- `useCardKeyboardNav({ containerRef, getGroups })` - arrow keys within a
  section, Tab straight to the next section (not the next card)

Cards get `data-card-id` + `tabindex="0"` + `role="article"`, also when Enter or
a click opens them: never `role="button"`, which flattens the links and buttons
inside a card. The section or list around such cards takes
`aria-describedby="card-open-hint"` (the hidden "Enter opent een kaart" in
`App.vue`), once per section rather than on every card.

### NLDD components (preferred over custom CSS)

**Look the API up, do not memorise it here.** The `nldd-design` skill ships
`reference.md` with every element's attributes, slots and events, generated from
the components themselves. A copy in this file goes stale silently: NLDD renamed
`nldd-tag`'s `variant` to `color` and removed a button variant within 0.8.x, and
an invalid value renders wrong without a warning. Check `reference.md`, or the
`.d.ts` in `node_modules/@nldd/design-system/dist/components/`.

Prefer a component over hand-written CSS. Things this replaced in Waggle, as a
sense of what is worth reaching for: `nldd-avatar` for initials discs,
`nldd-title` for headings, `nldd-tag` for status pills, `nldd-button-group` for
button rows, `nldd-banner` for banners (its `accent` variant supplies its own
icon - do not set `icon` on it), and `nldd-list` + `nldd-list-item` for a page
that lists cards - the built-in empty state beats a hand-rolled `<ul>`.

Two things the skill does not cover, because they are about our code:

- **The content colour inherits; do not restate it.** NLDD's content colour is
  `var(--semantics-content-color)`, `oklch(0.348 0.02 257.4)`, and it is not pure
  black. But you do not need a colour rule to get it: `base.css` sets it on
  `body` and every element inherits. Measured on a `<p>` whose only rule is
  `margin: 0` - it resolves to the token, not to `rgb(0,0,0)`.

  NLDD does supply this, in the same `html:has(nldd-shell) body` rule that
  carries the document font - and that rule does not match Waggle. So the `color`
  line on `body` is load-bearing for exactly the same reason the `font` line is
  (see "Two rules that look deletable and are not").

  **A dialog is the one exception.** `nldd-window` and `nldd-modal-dialog` hold
  a native `<dialog>`, whose UA `color: CanvasText` beats the inherited token,
  so `nldd-window > *, nldd-modal-dialog > *` in `base.css` restates it - a
  third load-bearing rule that reads like the dead CSS above. The font is
  unaffected. Both are asserted in `document-typography.spec.ts`.

  Reach for `--semantics-content-secondary-color` only for text that labels other
  text: timestamps, counts, channel and author names, file sub-labels. Not for a
  sentence the user reads. A greyed-out warning is the bug this rule exists to
  prevent.
- **`<h2 slot="header">` on a child of an NLDD component is valid** - they are
  Lit web components, not Vue ones. Vue's `vue/no-deprecated-slot-attribute` is
  disabled for `nldd-*` parents in `eslint.config.js`.

Layout helpers in custom CSS where NLDD has no primitive:
- "padding + flex column + gap inside a card" → a single rule
  `.body nldd-card > *` in the page (e.g. `Settings.vue`) rather than a
  `.panel` class per panel. It selects the slotted child of every card.

## Mattermost authentication

Two token routes: personal access tokens (a MM admin has to enable these) or the
`MMAUTHTOKEN` session cookie (always works, expires on logout). The backend
encrypts and stores it as a Bearer token; see the README for user-facing
instructions.

### Testing with multiple users locally

The dev Keycloak (`compose.dev.yaml`, realm `waggle-dev`) has two pre-seeded
users: `sam@example.com` and `noor@example.com`, both with password `welkom123`.
For multi-user flows: open a browser profile or incognito tab per user so the
SSO cookies stay separate.

Adding a third user is possible via `containers/compose-dev-keycloak.json`
(followed by `podman compose -f compose.dev.yaml down -v && up -d` to reset) or
via the Keycloak admin console on `:8082/admin` (admin/admin).

## Frontend structure

```
frontend/src/
├── App.vue                  # Mounts RouterView + MmStatusBanner
├── routes/                  # Top-level pages (Focus, ReadingList, Settings, Login)
├── components/
│   ├── MmStatusBanner.vue   # App-wide token-status warning on Focus + ReadingList
│   ├── cards/               # Card rendering, modal, thread view, helpers
│   ├── attachments/         # AttachmentPreview, DraftBadge
│   ├── composer/            # MessageEditor, ReplyComposer, EmojiPicker, ReactionBar
│   │   └── nldd/            # The nldd-text-editor subclass + its CodeMirror extensions
│   ├── focus/               # Focus-view-specific parts
│   ├── scheduling/          # SchedulePopover, QueuedSection, ScheduledStripModal
│   ├── sections/            # SortableSection, ProblemsSection
│   ├── notifications/       # useNotifications (raises nldd-notification)
│   ├── topnav/              # TopNav
│   ├── settings/            # AccountPanel, SyncPanel, PreferencesPanel, ExportPanel, ImportPanel, RecoveryKeyModal
│   └── nldd/                # Shared NLDD wrappers
├── api/                     # TanStack Vue Query hooks + fetch client
├── lib/                     # Framework-agnostic logic (markdown, cardIcons, focusSections, mmLinks, ...)
├── composables/             # Reactive helpers (useSlashFocus, useCardKeyboardNav, useFocusTrap, ...)
├── stores/                  # Module-level ref state (focusSections.ts, theme.ts)
└── types/api.ts             # Shared type defs (Card, ThreadMessage, etc.)
```

## Backend structure

Python 3.15 + FastAPI + SQLAlchemy-async + Alembic. Schema via Alembic revisions
in `backend/alembic/versions/`; `sync_runner._ensure_schema()` applies
`upgrade head` in the FastAPI lifespan and bootstraps the synthetic dev user when
`WAGGLE_DEV_SYNTHETIC_AUTH=1`.

- `waggle/api/` - FastAPI routers
- `waggle/integrations/mattermost.py` - MM client
- `waggle/services/` - sync_service, card_service, account_service, settings_service,
  outgoing_post_service, outgoing_files, cleanup_runner, scheduled_runner,
  planned_status_service, planned_status_runner
- `waggle/models/` - SQLAlchemy models
- `waggle/schemas/` - Pydantic request/response schemas (account, card, outgoing_post, settings)
- `backend/devtools/dev_seed.py` - dev-only seed, DELIBERATELY outside the
  `waggle` package (it does not ship in the prod image; app code never imports it)

## Git and PR conventions

- **Language**: commit messages, branch names, PR titles/descriptions and the
  CHANGELOG are in English (see "Language conventions" above).
- **The default branch is `beta`**, for as long as the product is in beta. There
  is no `main`: branch from `beta` and open every PR against it.
- **Merging**: with a merge commit, or a squash when the PR's commits do not
  matter on their own. Rebase is off: on GitHub it drops the signatures.
- **PR titles**: plain descriptive names, no conventional-commits prefix
  (`feat:`, `fix:`, etc.). No semver automation, and the changelog is built from
  fragments, not from PR titles - a prefix adds nothing and misleads when one PR
  bundles several kinds of change.
  - Yes: `Security hardening - review N1-N4 + downloadable attachments`
  - No: `feat: security hardening …`
- **Commit messages**: conventional prefixes are allowed but not required. One
  commit per logical change.
- **A changelog fragment, not an edit to CHANGELOG.md**: a PR that changes the
  product adds `changelog.d/<slug>.<kind>.md`, with `kind` one of `rollout`,
  `added`, `improved`, `fixed`, `internal` ("Under the hood": CI, security,
  deps, infra). The file holds only the text, no leading `- `. Never write in
  `CHANGELOG.md` yourself: `changelog-check.sh` fails text above the newest
  version, and a misnamed fragment. Docs-only PRs (a WDR, the README, this
  file) get no fragment. `git log` remains the source of truth for
  fine-grained history; the CHANGELOG is the readable summary. Format and
  kinds: `changelog.d/README.md`.
- **A feature users should hear about also gets an in-app note**, in Dutch, as
  `changelog.d/<slug>.note.md`: the "Waggle is bijgewerkt" banner. A
  `#### heading` per feature and a short paragraph on what the user can do now,
  in the words of the interface. The release joins these into `<version>.md`.
  Fixes and "Under the hood" items stay out of it.
- **An ordinary merge is not a release.** It goes to staging only. Robbert
  releases with `just release-prepare`, which opens a "Release <tag>" PR built
  from the fragments; merging that PR is the release (the `release-tag`
  workflow tags it and production follows). `just release-tag` is the same
  step by hand, for when the workflow fails. Do not run either, or merge a
  release PR, unless asked. See
  `docs/deployment.md#releasing`.
- **A change that makes the release undeployable gets a `rollout` fragment**:
  a migration that is not rolling-safe, a check query to run against production
  first. It becomes a "Note when rolling out" section at the top of the
  release. Rare - most releases have none.
- **Short and to the point**: release notes / CHANGELOG entries are terse - what
  changed plus a short why, ~1-2 lines per bullet. No elaboration, repetition or
  implementation detail (that belongs in `git log` / the PR description). One
  sharp bullet beats three explanatory ones.

## Changelog & releases

- `CHANGELOG.md` uses version headers `## [vYYYY.M.D]`, newest first, with
  reference links at the bottom to the release pages, plus an `[unreleased]`
  comparison from the newest version to `beta`; the next release goes in above
  the newest one. Keep that format - the release scripts and workflow match on
  it exactly, and `changelog-check.sh` fails a stale comparison.
- On a CalVer tag push, the `release` job in
  `.github/workflows/release-and-deploy.yaml` automatically creates a GitHub
  release with the notes from the matching `## [<tag>]` section; the step **fails
  if that section is missing or empty** (and thereby blocks the deploy). The
  release scripts live in `scripts/release/` (CI-only helpers stay in
  `.github/scripts/`) and are tested in CI via the `release-scripts` job. Token =
  `github.token`, no manual token.
- **A new script under `scripts/` or `.github/scripts/` comes with its tests
  in the same PR**, run from the `release-scripts` job. Offline: a fake
  command on `PATH` stands in for the network
  (`test-scan-release-images.sh`), and stdlib Python gets a `test_<name>.py` that `unittest discover` picks up. A
  script that runs only from a cron job breaks silently otherwise.
- A release is a PR from `release-prepare.sh`; the `release-tag` workflow (with
  `release-decide.sh`) tags it on merge, `release-tag.sh` by hand. The steps
  and their guards are in `docs/deployment.md`.

## Decision records

Decisions that are expensive to reverse and cheap to forget live in
`docs/wdr/` as numbered Waggle Decision Records (Context / Decision /
Consequences / Revisit when). Read `docs/wdr/README.md` before adding one, and
add one rather than burying the reasoning in a comment when the question is "why
do we deviate from X". A superseded record gets a successor, never an edit.

`docs/wdr/README.md` also lists decisions that deserve a record but do not have
one yet.

## Historical context

Architectural decisions and review context live in PR descriptions and commit
messages - `git log` is the source of truth. Core rules that survived from
reviews:

- **Source-side completion**: the source decides what "done" means. An external
  MM unsave -> card auto-completed; card-to-completed -> automatic MM unsave
  (with retry/backoff in `sync_service._run_cleanup_queue`).
- **Multi-tenant data layer**: every tenant table (`cards`, `connected_accounts`,
  `settings`, `sync_logs`, `outgoing_posts`, `audit_events`) has a `user_id` FK;
  queries always go through `Depends(require_user)` so cross-user leaks are not
  possible.
- **OIDC login via Keycloak**: server-side code flow with PKCE + confidential
  client (see `integrations/oidc.py` and `services/auth_service.py`). Refresh
  tokens are encrypted at rest in `oidc_sessions` (HKDF domain
  `waggle-oidc-refresh-v1`).

## Security primitives (mandatory patterns)

### HKDF domain separation

`WAGGLE_SECRET_KEY` is never used directly. Every crypto domain gets its own
HKDF-derived key via a domain string. When adding a new domain (e.g. a new kind
of token or signing use case): use a **new versioned string**
(`waggle-<domain>-v1`), never reuse an existing one. This prevents a compromise
of one key from exposing another domain.

Existing domains - the list in `backend/waggle/crypto.py`'s module docstring is
the one to keep in sync:
- `waggle-fernet-v1` - token encryption at rest (Mattermost tokens)
- `waggle-cookie-v1` - signed session cookie (itsdangerous)
- `waggle-oidc-refresh-v1` - OIDC refresh/access/id tokens at rest
- `waggle-oidc-state-v1` - SessionMiddleware secret for the PKCE-state cookie
- `waggle-parkedfile-v1` - parked outgoing attachments at rest
- `waggle-plannedstatus-v1` - text of planned Mattermost statuses at rest
- `waggle-iphash-v1` - HMAC for the pseudonymous origin marker (`ip_hash`)
- `waggle-cachekey-v1` - HMAC scope for the per-account channel-label cache

### Cookie security is environment-dependent

`cookie.Secure=False` in dev so login works over HTTP (no HTTPS needed on
localhost). In production (`WAGGLE_ENVIRONMENT=production`) Secure becomes true
automatically. `HttpOnly` and `SameSite=Lax` are always on.

### CSRF via Origin-header validation

All mutating verbs (POST/PUT/PATCH/DELETE) check `Origin` against
`WAGGLE_ALLOWED_ORIGINS`. See `backend/waggle/api/middleware.py`. Fetch calls in
the frontend set `Origin` automatically; CSRF via `<form>` or `<img>` sends a
different one. When adding API endpoints: the middleware picks up new routes on
its own - no extra setup.

### Rate limiting: per user, IP as fallback

The shared `limiter` (`api/auth.py`) keys on the authenticated user when the
session cookie verifies (one HMAC, no DB call), and on the remote IP otherwise
(login and other cookie-less endpoints stay IP-keyed). It is a bucket per user,
never one global key: `key_func=lambda: "global"` is forbidden, because one user
with a bad IP would lock out everyone. Any `@limiter.limit(...)` handler MUST
take `request: Request` as its first parameter (slowapi requires it).

### No password authentication

There is no local password login: authentication is OIDC only (plus the dev-only
synthetic-auth fallback). Do not add a password field, a hash column or a bcrypt
dependency back without reopening that decision - `waggle/auth.py` deliberately
carries session-cookie signing and nothing else.

## Dev/test data (the norm)

Never route test data through a dev branch in a prod endpoint. Two allowed
routes:

- **Test-boundary stubbing**: Playwright `page.route(...)` or FastAPI
  `dependency_overrides` for unit/e2e tests that need no real data. Examples:
  `tests/e2e/mention-autocomplete.spec.ts`,
  `tests/e2e/long-message-thread-scroll.spec.ts`.
- **Dev seed outside the request path**: `just dev-seed` calls
  `uv run python -m devtools.dev_seed` (`backend/devtools/dev_seed.py`,
  deliberately outside the `waggle` package so it does not ship in the prod
  image). It wipes and reseeds only the synthetic dev user; it refuses to run
  when `WAGGLE_ENVIRONMENT=production` or against a non-local database URL. Run
  it against a throwaway DB (its own `WAGGLE_DATA_DIR`) rather than your real
  `backend/data/`, even though it only touches synthetic-user rows.

The dev-login button on `Login.vue` is consistent with this: it appears only when
`GET /api/config` returns `dev_login_available: true` (derived from
`settings.dev_synthetic_auth`, default `false` in prod). The backend endpoint -
`POST /api/auth/login` - returns 404 when the flag is off, so the button is an
inert affordance in production.

## Mattermost API gotchas

- **Bulk-fetch format**: `POST /posts/ids` returns a **flat array of Post
  objects** (max 1000 ids per call; posts the caller cannot read are silently
  omitted). Verified against server source + OpenAPI; `get_posts_bulk` also
  accepts the PostList shape defensively for older forks.
- **Thread fetch**: `GET /posts/{id}/thread` returns a PostList with the
  root + all replies.
- **User display names**: `POST /users/ids` takes a list of IDs and returns a
  dict. Use it for thread authors.
- **Unsave (cleanup)**: `POST /users/{user_id}/preferences/delete`. Retry with
  exponential backoff (2^attempts minutes, capped at 240) and at most 8 attempts.
  See `sync_service._run_cleanup_queue`.
- **A custom status ends on the server's clock, but only clients hide it.** Set
  one with `expires_at` and Mattermost drops it on time without Waggle, yet
  `props.customStatus` on `GET /users/me` keeps the expired one: compare
  `expires_at` yourself (year 1 means no end). Clients also show that end next
  to the status, so Waggle sends none and clears its own statuses itself
  (`planned_status_service`). The text is cut at 100
  characters without an error, an unknown emoji name is a 400
  (`...emoji_not_found`), and Mattermost knows the iamcal names, not all of
  GitHub's (`mattermostEmojiName()`). Measured on 12.2.1.
- **Permalink -> app URL**: replace `https://host/team/pl/post_id` with
  `mattermost://host/team/pl/post_id` to open the desktop app. Helpers
  `toMmUrl()` + `mmLinkScheme()` in `frontend/src/lib/mmLinks.ts`.
- **A channel-wide mention does not count in a muted channel.** `@all`,
  `@channel` and `@here` land in the same mention map as a personal one and go
  through one `IncrementMentionCount`, so by default they do raise
  `mention_count`. But `MentionKeywords.AddUser` drops them when the member has
  `ignore_channel_mentions == "on"`, or is muted (`mark_unread == "mention"`)
  with `ignore_channel_mentions` still `"default"` - which is the default pair.
  A direct `@you` sits outside that branch and always counts. `@here` also
  needs the user to be `online`. Waggle passes `member.mention_count` straight
  through (`unread_service.mention_count`), so it inherits all of this:
  a muted channel seeds Meelezen, and an `@all` there will not lift a message
  into the Postvak. Say "bij naam genoemd" in UI copy, never "genoemd".
  The OpenAPI cannot settle this - `mention_count` has no description,
  `mention_count_root` is absent from the schema, and `ignore_channel_mentions`
  is missing from `ChannelNotifyProps`. Read the server source (verified
  against `mattermost/mattermost` at `80a0d4d`).
- **`posts/unread` is empty for a channel you never opened.** A member someone
  else added starts with `last_viewed_at` 0, and
  `GetPostsForChannelAroundLastUnread` returns an empty list on 0 before it
  looks at a single post, while the counters still run, so the row has a count
  and no messages. `mm_unread_channel_posts` reads the newest page from
  `GET /channels/{id}/posts` instead. Verified against `mattermost/mattermost`
  master on 2026-10-26 (`app/post.go`).
- **There are more memberships than channels, and that is correct.**
  `GET /users/me/channel_members` returns every membership, archived channels
  and channels of a deleted team included; `GET /users/me/channels` leaves
  both out unless you pass `include_deleted=true`. The surplus is those
  channels, so a membership without a channel row gets no Postvak row. The
  channel list is also never truncated: the server pages it internally and
  streams the whole list, which is why it ignores `page` and `per_page`.
  Verified against `mattermost/mattermost` at `53211e45b`
  (`GetChannelsByUser` vs `GetMembersForUserWithPagination` in
  `sqlstore/channel_store.go`).
- **Under Collapsed Reply Threads a reply in a thread you do not follow is
  unread nowhere.** It bumps `total_msg_count` but not `total_msg_count_root`,
  and the thread list (`.../threads?unread=true`) only carries followed threads.
  You follow a thread by replying, by being mentioned in it, by rooting it (not
  for a webhook post), or through the channel's `channel_auto_follow_threads`
  notify prop, which takes effect on the next reply. So a bot that answers its
  own post gives nobody else an unread row. Mattermost's own webapp shows the
  reply count and a Follow button under such a root, and nothing more; the
  Postvak does the same (`ThreadFooter.vue`, under every thread block, listed
  or not), except that a followed thread whose own message is unread stands
  open when the row loads: following resets the thread's cursor to now, so
  nothing in it is unread and it would otherwise look unchanged. Read history
  the reader pages back into stays folded, or every thread they once answered
  in would open. The follow click itself opens nothing - that is the fold
  button's job. In UI copy the thing you follow is "antwoorden" ("Antwoorden
  volgen"), not "draadje" or "bericht": what you follow is the replies, and
  the message itself does not change. Verified against
  `mattermost/mattermost` at `b20499b` (`app/notification.go`,
  `thread_footer.tsx`).

## OIDC gotchas

- **Backchannel logout**: `POST /api/auth/backchannel-logout` (form-encoded, no
  Origin check - it is a server-to-server Keycloak call). Validates a
  `logout_token` JWT and deletes the matching `OidcSession` immediately, without
  waiting for the next frontend poll. Implementation:
  - Validation via `validate_logout_token()` in
    `backend/waggle/integrations/oidc.py` (its own rules vs. id_token: the
    `events` claim is required, `nonce` is forbidden, `iat` at most 2 minutes
    old, `jti` required for replay protection).
  - CSRF bypass configured in `CSRF_EXEMPT_PATHS` in `middleware.py`.
  - In-memory `jti` cache (`_seen_jtis` in `auth.py`) with a 5-minute TTL
    (TODO: DB-backed for multi-replica deploys).
  - The `keycloak_sid` column on `OidcSession` stores the Keycloak session ID for
    an exact session match on logout.

## Schema evolution (Alembic)

Adding a new column or table:
1. Put the field on the SQLAlchemy model in `backend/waggle/models/`
2. `cd backend && uv run alembic revision --autogenerate -m "short description"`
3. Open the generated revision in `alembic/versions/<hash>_<slug>.py`, review
   what autogen produced (and adjust where needed - e.g. data migrations)
4. Commit both the model change and the revision
5. On the next app start, `_ensure_schema()` applies `upgrade head` automatically

DB conventions:
- `DateTime(timezone=True)` for all datetimes
- **Identifier columns are native `uuid`.** Declare them through the
  `Annotated` types in `models/base.py` (`UuidPk`, `UserFk`, `AccountFk`)
  rather than repeating `mapped_column`. **Nullability is not a reason to skip
  them**: write `Mapped[AccountFk | None]` and the `| None` supplies it, while
  the shared type still carries the foreign key, the `ondelete` and the index.
  A differing `ondelete` is a real reason - `audit_events.user_id` and
  `sync_logs.account_id` are `SET NULL`, so both keep their own
  `mapped_column`. There is no `CardFk` because `outgoing_posts.card_id` is the
  only card foreign key, and a shared type with one consumer is indirection
  without a payoff.
- **Autogenerate cannot write a type change on a referenced column.** Postgres
  refuses while the two sides of a foreign key disagree, and autogenerate emits
  no `postgresql_using`. Drop the constraints, cast, recreate - in one
  transaction, which Postgres gives you for free since its DDL is
  transactional.
- **Content columns are encrypted at rest.** `cards.source_data`,
  `cards.notes` and `outgoing_posts.content` are `EncryptedJSON`/`EncryptedText`
  (`models/base.py`): Fernet under their own HKDF domains, bytea in SQL.
  Nothing can filter or compare on them server-side - every check on their
  contents runs in Python after load, and a new such check must too.
- **Cards are refs-only.** `source_data` holds `post_id, channel_id,
  channel_name, permalink, thread_root_id` (+ transient `auto_done_reason`);
  message, author and attachments come live from
  `POST /api/mm/cards/content`. Do not add display or content fields back to
  the stored snapshot - that is the outbox display-snapshot's job only.
- **A JSON column is `JSON` here, not `JSONB`.** Waggle reads every JSON column
  whole and parses it in Python; nothing filters or indexes on JSON contents in
  SQL. `json` wins on exactly that pattern. Measured on 50k rows of a
  `cards.source_data`-shaped payload: whole-column SELECT 15-17 ms (`json`) vs
  87-90 ms (`jsonb`), INSERT of all 50k 136 ms vs 172 ms, same 39 MB on disk.
  `jsonb` only wins where Postgres itself does the work: `WHERE doc->>'author'
  = ...` is 6.5 ms vs 18 ms. Reach for `jsonb` when you add such a query, not
  before. Two more things `json` gives you: it stores the document as written
  (`jsonb` drops duplicate object keys and does not preserve key order or
  whitespace, so the cast back is lossy), and it can hold a NUL escape inside a
  string, which `jsonb` refuses - one Mattermost message containing it would
  otherwise be a permanent write failure.
- **A closed value list goes through `enum_column()`** (`models/base.py`), with a
  `StrEnum` next to the model as its only home. Both keyword arguments are
  mandatory and neither is cosmetic. Without `values_callable` SQLAlchemy
  persists the member *name*: the column ends up holding `'CANCELLED'` where
  every reader expects `'cancelled'`. Without `length` it derives the width from
  the longest value and *shrinks* the column (measured: `varchar(16)` to
  `varchar(9)` on `outgoing_posts.state`), which is a type change and a table
  rewrite, and it turns a rolling-safe release into a stop-then-start one.
  Constraint names are `ck_<table>_<column>`.
- **Those CHECKs are invisible to autogenerate and to the drift test, so the
  revision is hand-written.** `Enum(create_constraint=True)` yields a
  *type-bound* CheckConstraint and alembic filters exactly those out of its
  comparison (`autogenerate/compare/check_constraints.py`, `not
  sqla_compat._is_type_bound(ck)`). So `--autogenerate` emits nothing and
  `test_migrated_schema_matches_the_models` stays green with no constraint in
  any revision at all. What guards them is
  `test_the_migrated_schema_carries_every_enum_check_constraint`, which queries
  `pg_constraint` on a migrated schema by name; add the name there in the same
  commit as the column. The filtering is one-sided, so that same drift test has
  to exclude the type-bound names or it reports every one of them as "removed"
  once a revision creates it.
- **A hand-written `CheckConstraint` is the opposite case**: it is *not*
  type-bound, so autogenerate does see it, and declaring one in the model
  without its revision turns the drift test red. Declaration and revision land in
  one commit. (`settings.retention_*` are the two: they stay `Integer`, because
  `Enum(IntEnum)` renders `VARCHAR` and would change the wire contract to
  `"90"`.)
- **The database CHECK is the only guard on the write path.** Measured from
  three sides: SQLAlchemy's `Enum` raises `LookupError` on *reading* an
  out-of-set value, but accepts both an ORM write and a raw bind of one. So an
  enum column with no CHECK blocks reads only, which is the worst combination -
  one stray row makes the record unloadable while nothing stopped it going in.

Running the tests locally:
```bash
podman compose -f compose.dev.yaml up -d postgres
WAGGLE_DATABASE_URL=postgresql+asyncpg://waggle:waggle@localhost:5432/waggle \
  uv run pytest
```

## API and schema conventions

- **A datetime crossing an edge carries a timezone.** `UtcDatetime` in
  `schemas/_types.py` refuses a naive value, so no code below it needs to guess
  what zone a caller meant. Use it for anything parsed from a request body or
  an import bundle, not bare `datetime`. `test_schema_datetime_fields.py` walks
  `waggle.schemas` and fails on a bare `datetime` annotation, so a new field
  that forgets this does not reach beta.
- **Frontend types come from the backend schema, not from a second
  hand-written copy.** `frontend/src/types/api.generated.ts` is generated from
  the OpenAPI document (`just gen-types`); `frontend/src/types/api.ts` is the
  alias layer on top of it and the only file that imports from it directly.
  The drift gate lives in the **backend** CI job (regenerate, then fail if
  `git status` shows a diff) because the frontend job has no Python to build
  the app with. See `docs/wdr/0004-generated-api-types.md` for the payloads no
  generator can reach.

## DnD: position renumbering

Positions are integers with gaps of 100 (`100, 200, 300, ...`). When dropping
between two cards: `floor((before + target) / 2)`. With **dense positions** (the
average lands on before or target) the fallback is `before + 1` for descending
columns and `before - 1` for ascending ones. `renumber_column_if_needed` in
`card_service` redistributes when the min gap < 2 or the spread > 1M.

## Testing

- `cd frontend && npm run typecheck && npm run build` (`npm run typecheck` is
  `vue-tsc`; plain `npx tsc --noEmit` skips `.vue` templates and passes anything)
- `cd backend && uv run pytest -x -q` - needs Postgres running
  (`podman compose -f compose.dev.yaml up -d postgres`); there is no fallback
  database
- `just test` does both via the Justfile
- `just coverage` for backend (term/html/xml) + frontend
  (text/html/lcov/json-summary). Reports in `backend/htmlcov/` and
  `frontend/coverage/`.
- CI: `.github/workflows/ci.yml` runs tsc+build+pytest on every PR and push
  to `beta`, one `backend-test` job on Postgres with `-n auto`

## Gotchas (session learnings)

- **NLDD retires tokens inside 0.8.x patch releases, and a dead `var()` is
  silent.** A `var()` pointing at a custom property nobody defines is invalid at
  computed-value time: the whole declaration is dropped, no warning anywhere.
  0.8.75 removed all four `--primitives-font-family-*-fallback` tokens and put
  the app on Times at 16px app-wide; typecheck, eslint, vitest, the build and
  the Playwright e2e suite all stayed green. `--shadow-md` and `--color-focus`
  went the same way earlier. `src/styles/nlddTokens.test.ts` now fails on a
  `var()` that has neither a definition nor a fallback, and on a property we
  set (`--_avatar-*`, `--_box-*`) that NLDD no longer defines - run it before believing
  an NLDD bump is clean, and never conclude a bump is safe from CI alone.
- **A design-system bump needs eyes, not only gates.** Names surviving does not
  mean values did. 0.8.71 flipped `--components-card-box-shadow` from level-1 to
  `none` and `--components-card-corner-radius` from 0px to 10px; 0.8.75 moved the
  banner frame off `:host` into a shadow wrapper, which broke a compensating rule
  in `RetentionIntroBanner`. None of that is detectable by a name check. Build it,
  serve it, and look at Focus, Instellingen in its error state, and an open menu.
- **`nldd-icon` takes `--context-content-color`, not the `color` around it**
  (0.23). A `color` rule on the icon itself still wins, but one on an ancestor no
  longer reaches it, silently: the icon turns the page's content colour. Where
  our CSS colours a button or row that holds an icon, set
  `--context-content-color` to the same value beside the `color`, as NLDD does.

- **CSS modules spec order**: an `@media` rule *before* a generic `.foo` rule in
  the same stylesheet loses on source order at equal specificity. Fix: higher
  specificity (`.parent .foo`) inside the media query. Example: `.modal .body` in
  `CardDetailsModal.vue`.
- **NLDD web components in Vitest**: `<nldd-radio-button-field>` and friends are
  Lit elements that do not boot in happy-dom. Test by dispatching a
  `CustomEvent('change', { detail: { value/checked, ... } })` straight at the host
  element - the Vue listener picks up `detail`.
- **A Vue listener can miss an event in a test that mounts and dispatches in the
  same millisecond.** Once one Vue listener has handled the event, Vue skips
  every later one on its path that was attached in that same millisecond
  (`e._vts <= invoker.attached`), so the test passes or fails on speed. It
  happens on a `<div>` as much as on an `nldd-*` element. Dispatch on the
  element that carries the handler. When the path itself is what you test, mount
  with `vi.useFakeTimers({ toFake: ['Date'] })` and move the clock on before
  dispatching.
- **A misspelled prop *name* is silent; a wrong prop *value* is not.** Measured:
  `rows="5"` where a number is wanted is `TS2322`, while `:notes-mark="true"` on
  a component that declares `notesMarks` produces no diagnostic at all. The
  difference is `strictTemplates`, which is off - and turning it on yields 142
  errors today, nearly all `data-testid`, `slot`, `on*` and `id` rejected by
  NLDD's generated Vue types, so it is a project, not a flag. Until then: a
  *required* prop is checked (omitting it is `TS2345`), so make a prop required
  when forgetting it is the failure you fear. Bundling two props that are only
  useful together into one object gets you the same protection for the pair -
  a missing key in an object literal is `TS2741`.
- **`aria-*` never binds to a prop under vue-tsc.** It is in the compiler's
  `htmlAttributes` list, so it is emitted raw and absorbed by the trailing index
  signature. At runtime Vue still camelizes it onto the prop, so `aria-label`
  *works* - it just type-checks identically whether you pass it or not, which is
  how the reply composer shipped with no accessible name. Name such a prop after
  the component's own attribute (`accessibleLabel`) instead.
- **Vue's dev warnings do not surface in this vitest setup.** A probe component
  mounted with a required prop missing prints no "Missing required prop". A
  green run is therefore no evidence that props are being passed correctly;
  `npm run typecheck` is.
- **Props vs attributes on an `nldd-*` element**: Vue sets a *property* when the
  custom element defines one and falls back to `setAttribute` when it does not.
  The stubs in `src/test-setup.ts` are bare `HTMLElement`s, so a binding that
  becomes `el.initials` in the browser shows up as `attributes('initials')` in a
  test. Asserting on the attribute is fine, but it is testing the stub - do not
  conclude the attribute exists in production. `NLDD_TAGS` is not about warnings:
  `vitest.config.ts` sets `isCustomElement: tag => tag.startsWith('nldd-')`, so
  Vue never warns for these. Register a tag there when a test needs the element
  to behave (a stub with `show()`/`hide()`), and keep the list complete anyway.
- **A `false` boolean binding on an `nldd-*` element is not nothing.** Vue writes
  `setAttribute(key, "false")` whenever the element has not upgraded yet, and
  NLDD reads these with `hasAttribute()`, for which `"false"` is true. Bind
  `cond || undefined` for anything NLDD tests that way - `invalid` above all,
  since a stray `invalid` attribute makes `nldd-form-field` reveal its error
  text permanently.
- **NLDD web components in Playwright**: `fill()` does not work on a
  custom-element host (e.g. `<nldd-text-field>`). Pierce the shadow DOM with a
  chained locator: `page.locator('#id').locator('input').fill('...')`. The
  internal native `<input>` receives the input event; NLDD re-emits the value to
  the Vue handler.
- **The editor element does not boot in happy-dom**: `<waggle-text-editor>` is a
  custom element and needs `attachInternals`, which happy-dom lacks. Importing it
  also re-registers the `nldd-*` tags `test-setup.ts` stubs, so a component test
  that reaches it fails on `the name "nldd-icon" has already been used`. Mock
  `nldd/NlddMarkdownEditor.vue` as a `<textarea>` (see `MessageEditor.test.ts`)
  and test the editor logic against a bare CodeMirror `EditorState`/`EditorView`,
  which happy-dom does run (`notesMarks.test.ts`, `linkCommands.test.ts`).
- **Keep the element in a `shallowRef`**: it is a web component, not reactive
  data, and a Vue proxy around it hands CodeMirror new identities for its own
  state objects.
- **Restarting the preview backend**: the `:8090` preview runs without
  `--reload`. On backend code changes, kill and restart it explicitly, or you
  will get `{"error":"not found"}` on new endpoints.
- **Preview port taken by another worktree**: uvicorn then fails to bind and
  exits quietly, while `curl` still returns 200 - from that other server, serving
  a build without your changes. You screenshot someone else's branch and conclude
  your code is broken. Compare the bundle hash in the served `index.html` against
  your own `dist/`; that is the only check that catches it. Full recipe in the
  `run-waggle` skill.
- **Frontend bundle cache**: after `npm run build` the browser caches the old
  `index.html` with the old bundle hashes. Hard-refresh (Ctrl/Cmd+Shift+R) or
  DevTools -> Network -> "Disable cache" to actually see the new build.
- **Testing login locally**: start the preview with
  `WAGGLE_DEV_SYNTHETIC_AUTH=1` and use the dev-login button, or run the dev
  Keycloak from `compose.dev.yaml` and log in as `sam@example.com` /
  `noor@example.com` (password `welkom123`).
- **A sticky element under a scroll container's padding**: a `top: 0` sticky lets
  a sliver through when the scroll container has `padding-top`. Move the padding
  to the inner list element (see `ThreadView`).
- **E2E tests use port 18190**, configurable via `WAGGLE_E2E_PORT`. Not 8090 -
  that conflicts with preview/dev. See `frontend/playwright.config.ts` +
  `tests/e2e/fixtures/start-stack.sh`.

## Open items

The [GitHub issues](https://github.com/DigiGilde/waggle/issues) are the
list. Do not restate it here: a second copy goes stale and nobody notices.

## Not in scope for v1

- GitHub integration (removed, will return later)
- RSS feeds (the data model is prepared via `status='reading_list'`)
- Realtime updates over websocket
