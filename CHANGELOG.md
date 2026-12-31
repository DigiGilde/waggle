# Changelog

All notable changes to Waggle are documented in this file.

Quoted strings in `"..."` are the literal Dutch labels in the interface.

What is merged but not yet released is in [changelog.d/](changelog.d/README.md),
and the code since the last release in [this comparison][unreleased].

## [v2026.12.31]

### Added

- A "Status" page to set your Mattermost custom status, emoji and text, now or
  for a planned period: whole days, or with a time. Also shows the status each
  server has now. Waggle clears the status at its end, unless you set another one
  by hand in between. The end is not shown in Mattermost.
- "Kopieer link" sits next to every button that opens Mattermost, and copies a
  web link you can send to someone else. When the browser refuses to copy, the
  link is shown so you can select it.
- A link can open one concept: `/concept-berichten?bericht=<id>`. It survives
  signing in, so it also works from another app.

### Improved

- Warnings and errors at login, on "Welkom", in the import, on a server in
  Instellingen and on a card whose unsave failed now look like every other
  notice in Waggle.
- The logo is better balanced: the W fills its block as in the browser icon and
  is as large as "aggle", on the login page as well as in the header.
- The formatting toolbar moves its buttons into the "..." menu a few at a time as
  it narrows. Choosing "In kanaal" as the destination could hide seven at once.
- The search bar, the emoji search and the link field are NLDD fields. "Sluiten"
  closes the search bar, the cross only clears it. On a phone the link field has a
  line of its own.
- More buttons and checkboxes come from NLDD, with its size, colours and focus
  ring: in the lists and the Postvak, in an open card, on an attachment and on
  an enlarged image or video, and in the import preview. On a phone, the "…" in
  front of a channel name opens an NLDD menu, and the arrows stay visible on top
  of a white image.
- The buttons at the top right of a window are smaller, the same size as
  the other icon buttons.
- The planning panel is now NLDD's popover, a bottom sheet on a phone, with NLDD's
  radio buttons, checkboxes and list of times. Tab stops at that list once and
  the arrow keys walk it. "Zelf kiezen…" asks for the date first, then the
  time, and keeps what you typed when you open it again.

### Fixed

- A checkbox in Instellingen saved twice on every click. It now saves once.
- Enter on a button or link inside a card in "Nog te doen" now activates that control instead of opening the card.
- Letter shortcuts you switched off no longer come back on after a reload
  for as long as the settings take to load. In a new browser they start
  once the settings are in.
- Cancelling the file picker while adding an attachment closed the whole
  window. It now stays open, with your text in it.
- Deleting your account now also clears what the browser kept: drafts of card
  replies, recent mentions and channels, and cached images. Only logging out
  did that.
- A reply you were typing in the Postvak or Meelezen is kept when the page
  reloads within half a second of your last key.
- When the server's disk fills up while an attachment is still coming in, you
  now see that there is too little room, instead of a parsing error.
- The profile card of someone mentioned in a direct message no longer offers
  "Open in Mattermost": that link went nowhere.

### Under the hood

- Notifications are raised with NLDD's own `NLDDNotification.show()` instead of
  elements Waggle built itself.
- Waggle lives at `github.com/DigiGilde/waggle`: CI runs on GitHub Actions, and new images are published as `ghcr.io/digigilde/waggle-backend` and `waggle-frontend`. The default branch is `beta` for as long as the product is in beta.
- A pull request with the label `preview` gets its own deployment on ZAD, with
  an empty database, until the label goes or the pull request closes.
- API requests have a size limit: 5 MB by default, with more room for
  attachments and for importing your data.
- Every page stands in NLDD's `nldd-shell` and `nldd-page`, which now set the
  background, font, text colour and landmarks. The cards on the login and
  "Account verwijderd" pages sit a little higher.
- Dependencies move on: FastAPI 0.169.0, Authlib 1.10.0, marked 18.4.4,
  DOMPurify 3.5.2, vue-router 5.7.7 and Vite 8.4.6 among them, plus refreshed
  base images and security updates for ws, minimatch, glob and js-yaml in the
  build tools.

## [v2026.12.22]

### Fixed

- Text you typed in a note while Waggle was saving it could be lost. It is
  now kept.
- After you edit a note on "Notities", its card shows the new text when you
  reopen it.
- In the Postvak, an open reply field no longer overlaps the line below it
  ("Verberg antwoorden"), and the buttons on a message no longer touch its
  edge.

### Improved

- Pointing at a row in Postvak or Meelezen highlights the whole row, the
  three-dot menu included.

### Under the hood

- Security updates for system packages in the images: glibc
  (CVE-2026-136270) and shadow-utils (CVE-2026-150246) in the backend, and
  busybox (CVE-2026-124747, CVE-2026-38754) in the frontend.
- NLDD design system 0.24.0 to 0.33.0: square corners throughout. Three of
  Waggle's own workarounds that NLDD now covers are gone.
- Dependencies move on: Python 3.15.3, FastAPI 0.168.3, Vue 3.5.48,
  vue-router 5.7.6, marked 18.4.2 and Vite 8.4.4 among them.

## [v2026.12.7]

### Fixed

- The planning panel can be scrolled when it is taller than the window, so
  "Zelf kiezen…" can be reached. Before 08:00 it often is, because "Vandaag
  08:00" adds a row.
- On a Monday before 08:00 the planning panel offered "Maandag 08:00" next
  to "Vandaag 08:00", for the same moment. Now only "Vandaag 08:00" is left.

### Under the hood

- Security updates for DOMPurify (3.5.1) and filelock (4.3.3).
- Dependencies move on: FastAPI 0.165.2, Vue 3.5.47, vue-router 5.6.1,
  marked 18.4.0 and Vite 8.4.1 among them, plus refreshed base images.

## [v2026.11.15]

### Improved

- A file or screenshot pasted into "Nieuw bericht" is attached, as in a reply.
- Files attached to a message look like the rest of the design system: each
  is a button with its type icon and a visible focus ring, the download beside
  it.
- The "Bubble up" button in a card row tells a screen reader when the card
  comes back up, and matches the icon buttons beside it.
- The "Status" row of an open card is built from NLDD toggle buttons: the
  current stage is shown pressed instead of dimmed.

### Fixed

- A long URL in a queued message or its error no longer runs out of its box in
  "Uitgaande post" and in a card: it is cut short with "…" and "Meer lezen"
  shows it in full.
- A table in a message has a frame, cell padding and a bold header row: a narrow one hugs its content, a wide one scrolls inside its message.
- The download button on an attachment in "Uitgaande post" downloads the file
  again instead of opening its preview.

### Under the hood

- Python dependencies are pinned exactly, like the npm ones, so the weekly
  Python PR locks the versions it names instead of newer releases that are
  still inside the three-day wait. Security fixes still lock at once.
- NLDD design system 0.19.0 to 0.24.0: rounder corners, a light grey line
  beside a quote, and small controls 34px high. A chosen menu item blinks
  once before the menu closes, and the date and time pickers close with
  "Klaar". A dozen of Waggle's own workarounds that NLDD now covers are gone.
- Dependencies move on: FastAPI 0.163.0, Authlib 1.9.6, marked 18.2.0,
  vue-router 5.5.1, DOMPurify 3.4.18 and Vite 8.3.8 among them, plus Node
  26.13.1 for the frontend build and refreshed base images.

## [v2026.11.8]

### Added

- On a phone, a long press on an emoji reaction shows every reaction on the
  message, with a tab per emoji listing who reacted, without reacting yourself;
  a short tap still adds or removes your reaction.
- The emoji picker and the `:` list in the composer offer the Mattermost
  server's custom emoji: a "Zelfgemaakte emoji" group in the picker, ranked
  among the standard ones in a search, and `:name:` written into the
  message.

### Improved

- Every queued message, new messages and Postvak replies included, is edited
  in place, in "Uitgaande post" and in a card alike: text, attachments and,
  with "Tijdstip wijzigen", the send time. It is not sent while the edit
  dialog is open, so the old text never goes out, and an edit left open well
  past the send time is flagged app-wide. A long queued message opens in
  full with "Meer lezen".
- "Annuleren" says what it does: "Account houden", "Koppeling houden",
  "Niet toevoegen" or "Niet wijzigen". In the Mattermost token forms it
  moved to the form's title, away from "Opslaan en testen".

### Fixed

- A session cookie renewed during a key rotation is now signed with the new
  key, so it stays valid after `WAGGLE_SECRET_KEY_LEGACY` is removed.
- On a phone, "Download" and "Nieuw tabblad" of an attachment preview sit in
  its "Meer" menu; it used to say "Geen opties beschikbaar".
- Emoji such as ❤️, ☀️ and ✈️ show in colour in reactions, messages and the
  emoji picker; they used to render as a black text symbol.
- A screen reader hears whether a message's emoji picker is open: the react
  button now says it opens a dialog and whether it is expanded.
- The list of who reacted no longer takes focus when it opens: Tab stays on a
  reaction (so Enter toggles it), and hovering a reaction while typing a
  reply no longer swallows what you type.
- Taking back a reaction by keyboard keeps focus nearby, on the next or previous
  reaction or the button that adds one, instead of dropping it on the page.

### Under the hood

- Supply-chain hardening: a failed nightly scan now really opens its issue,
  gitleaks scans the full git history in CI, `pre-commit` and `bandit` are
  locked in `uv.lock` and audited, npm runs no install scripts, and Renovate
  holds new npm and PyPI releases back for three days (except security fixes
  and lock file maintenance).
- The nightly security scan also runs `trivy image` on the newest release's
  images, so a CVE published after the release opens the failing-scan issue.
- The backend image picks up Debian's fixes for apt and zlib, which that scan
  found in v2026.11.1. Dependencies move on too: authlib 1.9.5, cachetools 8,
  SQLAlchemy 2.1.8, marked 18.1.3 and @tanstack/vue-query 5.107.1 among them,
  plus refreshed base images and the open dev and CI updates.
- NLDD design system 0.13.2 to 0.19.0. The composer's own typeahead live
  region and @-mention insert give way to NLDD's, the axe exception for the
  file field is gone now that NLDD names its button correctly, and the time
  picker behind "Zelf kiezen…" no longer stalls on a quick second tap
  mid-glide.
- A GitHub outage no longer stops CI: uv comes from Astral's own mirror first,
  and the SBOM job runs in the digest-pinned trivy image from GHCR instead of
  downloading a trivy binary from GitHub Releases.
- CI holds up on a busy shared runner: the backend tests run on two workers
  instead of one per runner core, and the `release-scripts` job and the
  `npm audit` step no longer trip over `grep -q` under `pipefail`.
- Two syncs creating one user's settings row at once no longer collide on
  `settings_pkey`, which left one account re-syncing 30 s later instead of
  after its interval.
- Two quick clicks setting the same triage rule no longer fail with a 500
  on `ux_triage_rules_scope`; the last one wins.
- Two OIDC callbacks for one new user (two tabs, a double submit) no
  longer collide on `ix_users_oidc_sub` and fail the login with a 500.

## [v2026.11.1]

### Under the hood

- The backend image moves to Python 3.15.2 and CI to uv 0.13.6, plus the open
  Python, npm, container-image and CI updates.

## [v2026.10.30]

### Added

- The tooltip of a button names the key that does the same thing: a card's
  actions, the status buttons of an open card, "Antwoord" in the Postvak and
  the editor toolbar. A screen reader hears the Postvak's R as well.

### Improved

- The "@", "~" and ":" suggestions run in the design system's own typeahead
  instead of Waggle's: real combobox semantics for screen readers, Tab picks
  like Enter, names in any script or with a "+" are found, and a failed load
  says so.
- A message looks as it did in the composer: a quote has NLDD's quote border
  with the text in the normal colour instead of grey, a task-list item shows
  its checkbox in place of the bullet, and the reply preview after sending
  matches the thread.
- "Takenlijst" in the formatting toolbar shows an empty checkbox, like the
  list it inserts.
- A post on "Uitgaande post" is an NLDD card that opens as a whole, like the
  cards on "Nog te doen", while a link in it opens only the link. A failed or
  cancelled post offers "Openen", "Opnieuw verzenden" and "Verwijderen" as
  NLDD buttons.
- PDF and markdown attachments show their own file icons ("PDF", "MD"), and
  the download button on a file card names the file in its tooltip.
- The import file picker is a drop area that shows the accepted type
  ("Toegestaan: JSON"). A file can be cleared again, a drop of the wrong type
  is refused on the spot, and a rejected file shows its error under the field
  instead of in a banner.
- A mention's profile card closes with an NLDD icon button beside the name
  instead of a small cross in the corner.

### Fixed

- Searching a long Leeslijst or Nog te doen no longer freezes the page:
  typed letters show at once, and clearing the search term no longer rebuilds
  every card.
- Offline, a page already visited still opens, and one not loaded yet keeps
  the current page and says "Geen verbinding", instead of the browser's
  offline error page or "Inloggen". A server error shows in the outage bar
  instead of sending you to "Inloggen" too.
- "Zelf kiezen…" in the planner refuses a time already past today and says
  from when it can, where "Klaarzetten" used to end in an English server
  error. A date or time it cannot use is marked, with the reason.
- A click beside an onboarding step no longer brings it back on top of the
  popover you just opened, or pulls focus out of the field you are typing in:
  the step waits until you are done.
- Escape on a mention's profile card inside an open card closes only the
  profile card, not the card as well.
- A screen reader announces the open card's current status as current, and
  Tab no longer skips it. "Toon mijn notities" no longer announces itself as
  pressed.
- Tab past the last item of a menu (the main menu, the formatting toolbar)
  goes on after the button that opened it instead of jumping to the top of
  the page, and VoiceOver in Safari reads the requirements under a field
  (NLDD 0.13.2).
- A smiley such as `:)` typed in a code block stays as typed instead of
  turning into an emoji.

### Under the hood

- Node 26 (Active LTS) for the frontend build and CI, the open minor and
  patch updates for npm and Python, and refreshed lock files (22 Python and
  66 npm transitive dependencies).
- Direct npm dependencies, `@nldd/design-system` included, are pinned exactly
  and move only as a named Renovate update; Renovate refreshes
  `package-lock.json` weekly for the transitive ones.
- CI installs the backend with `uv sync --locked`, so a `uv.lock` that no
  longer matches `pyproject.toml` fails the build instead of being
  re-resolved silently.
- The trivy filesystem scan downloads its vulnerability database in a retried
  step of its own, so a failed download no longer fails the scan as a finding.
- `just release-prepare` pushes the release branch and opens the release PR
  itself, with `tea`.
- The e2e suite no longer fails a test that ends while a stubbed route is
  still in flight.

## [v2026.10.28]

### Improved

- The composer hides markdown syntax through NLDD's own `syntax="hidden"`
  (NLDD 0.13): code blocks get syntax highlighting, a language label and a
  "Kopieer" button. Replaces Waggle's own marker hiding and quote bar.

## [v2026.10.27]

### Added

- Postvak: "Draadje tot hier gelezen" under an open thread marks its replies
  read up to the last one you scrolled past; the rest stays unread.
- A reply you start typing in the Postvak or Meelezen is saved as a concept,
  so marking the message read no longer loses it. It shows in "Concepten",
  where you can finish it with the thread beside it.

### Improved

- Done and read cards outside their own section, as on "Notities", carry a
  "Voltooid" or "Gelezen" tag, so their state no longer rests on colour alone.
- Replacing all data on import asks you to type "vervang alles", shown in
  lowercase and accepted in any case, so caps lock is no longer needed.

### Fixed

- Done and read cards, as on "Notities", are greyed with the secondary text
  colour instead of faded: the fade took their text under WCAG AA contrast.
- A code block, table or long URL in a message no longer runs past the
  message's frame in the Postvak, Meelezen and a card's surrounding
  messages; code blocks and tables scroll sideways instead, which mostly
  mattered on a phone.
- Moving a card with Alt+ArrowUp/ArrowDown no longer snaps it back to an
  earlier position when a list refresh lands in the middle of a burst of
  moves.
- "Openen in Mattermost" in a message's menu opened Mattermost in Waggle's
  own tab; it opens a new tab, or the desktop app, now.
- Screen readers: cards are articles instead of one big button, and each card
  section says "Enter opent een kaart"; a Postvak row's name starts with the
  text it shows; a queued post's original message sits outside its button.
- Waggle pinned to a phone's home screen picks up a new version again, and a
  page like "Instellingen" no longer fails to open after a deploy: the app
  now reloads itself instead of asking for files the deploy removed.
- "Concepten" keeps the line breaks of a concept instead of running its
  lines together.
- A Postvak row for a channel someone added you to, and that you never
  opened, now shows its messages instead of "Geen berichten om te tonen."

### Under the hood

- `just release-prepare` and `just changelog-draft` run on macOS's bash 3.2
  again, and the release-script tests pass there too.
- The CI helpers in `.forgejo/scripts/` are tested offline in CI: the
  Renovate sha refresh, the nightly-scan issue reporter and the anonymous
  ghcr.io pull check.

## [v2026.10.26]

### Added

- Muted Mattermost channels show in Meelezen with their full unread count,
  instead of nowhere. "Verborgen kanalen" in a row's menu hides a channel from
  both pages (a mention still reaches the Postvak); Instellingen lists the
  hidden channels and brings one back with "Afleveren in".

### Improved

- A row's "Volg mijn Mattermost-zijbalk weer" is now "Laat Mattermost weer
  bepalen", since the mute now decides too, not only the sidebar.

### Fixed

- An unread reply in a direct message or group thread counts once, not once
  per team you are in.

### Under the hood

- An ordinary merge to `main` goes to staging; a release is a PR from
  `just release-prepare`, and merging it tags and deploys. What a PR changes
  goes in fragments in `changelog.d/`, changelog and in-app note alike, so open
  PRs no longer collide in CHANGELOG.md.
- NLDD design system 0.8.92 -> 0.11.0: lighter status bars, and on a phone
  the Postvak server tabs sit behind a "Meer tabs" menu.

## [v2026.10.25]

### Under the hood

- Security updates for dompurify (3.4.17), vite (8.3.5), @vitest/ui (5.0.5),
  markdown-it (15.0.3) and happy-dom (21), plus the open npm, Python,
  container-image and CI updates.
- The backend runs on Python 3.15.
- Renovate refreshes `backend/uv.lock` weekly. A dependency that only exists
  in the lock was out of reach of every other rule, which is how a filelock
  CVE reached main.
- The security scan runs nightly instead of weekly, and a failed scheduled run
  opens or updates an issue. A red cron posted no status anywhere, so nobody
  saw it until the next push.

## [v2026.9.28]

### Postvak & Meelezen

- Attachments show as the same file cards as on a card: an HTML, PDF, text or
  video file opens in its preview instead of downloading.
- The image viewer steps to the previous and next image of the message, also
  in the card's own message and its channel context.

## [v2026.9.27.5]

### Release notes

- "Nieuw in Waggle" in the menu lists the release notes of every version,
  newest first.
- The banner shows only what is new since your last visit, with a button
  to that page.

## [v2026.9.27.4]

### Release notes

- Fixed: "Nieuw in Waggle" skipped a second release on the same day, so the
  note on following replies (27 september) never showed, and dismissing such
  a note would not have been saved.

## [v2026.9.27.3]

### Postvak & Meelezen

- "Volg antwoorden in dit kanaal automatisch" shows its new setting as soon
  as you pick it, and goes back if saving fails.

## [v2026.9.27.2]

### Mentions

- Fixed: an @-mention of someone outside the channel stayed plain text. It
  now shows their name and opens their profile card, as in Mattermost.

## [v2026.9.27.1]

### Postvak & Meelezen

- Under a message with replies you do not follow: "Toon N antwoorden", the
  time of the last reply and "Antwoorden volgen", as in Mattermost.
- "Volg antwoorden in dit kanaal automatisch" in the row menu follows every
  thread in a channel.
- Every thread folds with one button under its message and says how many
  replies are new; "Nieuw" marks the first one, and a long run of read
  replies folds into "Toon N eerdere antwoorden".

## [v2026.9.27]

### Status messages

- A narrow orange bar at the top of every page says Waggle is a beta:
  "Bètaversie - Waggle is in ontwikkeling en kan fouten bevatten".
- An outage ("Storing: Waggle is tijdelijk niet bereikbaar") is now a narrow
  bar at the top too, in NLDD's `nldd-status-bar`.
- An expired Mattermost token, or no Mattermost account yet, now shows as an
  NLDD banner in the page with a button to Instellingen.

## [v2026.9.26]

### Notifications

- Notifications are now NLDD's `nldd-notification`: top right, stacked as a
  deck, and 5 seconds for every message. Undo on sending and on throwing
  away a draft follows that, 5 seconds instead of 10. A failure stays until
  you close it.

### Postvak & Meelezen

- Fixed on phones: no sideways scrolling, channel and author names stay
  readable, and the reply toolbar fits on one line with "Verzend".
- Fixed: an @-mention stayed plain text. It now shows the person's name and
  opens their profile card, as on a card. The quoted message on a concept or a
  queued reply shows the name too.

### Profile card

- "Stuur een bericht" on the profile card of an @-mention opens a new message
  to that person, with the cursor in the message.

### New message

- Searching "Aan" puts the 1:1 conversation with someone first, then group
  conversations, then channels. A 1:1 is also found by its @username.

### Concepten, Uitgaande post, Notities

- The empty state on these pages is NLDD's `nldd-inline-dialog`, the same one
  the reading list uses.

### Under the hood

- NLDD design system 0.8.90 -> 0.8.92.
- A failed login is audited once per reason and client address again, not once
  per reason for everyone: the address is now the router's, verified on
  staging and production. The per-window count of distinct addresses, which
  only served to spot a forged header, is gone.
- All rendered markdown goes through one `SafeMarkdown` component, the app's
  only `v-html`; eslint now refuses `v-html` anywhere else.
- A message can no longer draw a text field into Waggle: of `<input>`, only the
  task-list checkbox is kept, and it cannot be ticked.
- The composer inserts at the caret and sets lists, tasks and headings with
  NLDD's own commands; "Takenlijst" now also works on a selection of lines.

## [v2026.9.25]

### Postvak & Meelezen

- "Tot hier gelezen" no longer makes "Toon eerdere berichten" and the end of
  the row look like they are loading; they wait until it is done. "Toon
  eerdere berichten" says "Eerdere berichten laden..." instead of a spinner.

## [v2026.9.24]

### Postvak & Meelezen

- Fixed: "Toon eerdere berichten" and "Toon N eerdere antwoorden" scrolled the
  page up; the message you were reading now stays where it was.
- "Tot hier gelezen" shows it is busy until the row has updated, and a row
  read to the end hands focus to the next one.
- Fixed: "Tot hier gelezen" stayed disabled after a deleted message or below a
  very long one.
- Fixed: a muted channel with a mention opened empty.

### Under the hood

- The client address is the one the ZAD router appends to `X-Forwarded-For`,
  not the one the caller wrote: the app counts proxy hops
  (`WAGGLE_TRUSTED_PROXY_HOPS`, image default 1) instead of uvicorn's
  `--forwarded-allow-ips`, which ZAD had at `*`.

## [v2026.9.23]

### Spell check

- The browser's spell check now works in replies, new messages and notes.
  Switch it off under Instellingen ("Spellingscontrole bij typen").

### Postvak

- Fixed: a new message that already had replies appeared twice in an expanded
  row.
- Fixed: in dark mode a team logo with dark lines vanished into its dark
  avatar circle. Avatars now keep their light-mode circle in both themes.
- "Tot hier gelezen" no longer shows a toast with an undo that suggested the
  read state could be put back; only a failure is reported. Its tour step now
  says plainly what it does.
- Fixed: "Tot hier gelezen" stayed disabled on a row whose only unread
  message was your own (after "Markeer als ongelezen"). Your own posts past
  the read cursor now count as unread, as they do in Mattermost.

### Uitgaande post

- Fixed: a long link in the original message filled the whole two-line
  preview and hid the text after it; it is now cut off on one line.
- Fixed: the queued message showed raw markdown (`[tekst](url)`) cut off at
  120 characters; it now renders like the original above it.
- A message that did not go out now shows on every page: a banner with a
  link to Uitgaande post, and a count on its menu item.
- A failed or cancelled message is never a dead end: "Openen" takes it back
  as a draft, "Opnieuw verzenden" sends it again, "Verwijderen" lets it go.

### Messages

- Fixed: bot posts that carry their content in message attachments showed
  up empty. Waggle now renders those attachments below the message text.

### Under the hood

- Merging is releasing: a push to `main` with entries under Unreleased
  promotes them to a dated section, tags it and deploys production. Staging
  only runs under a release hold; see `docs/deployment.md`.

## [v2026.9.21.1]

### Postvak

- Fixed: an expanded row listed thread replies as new channel messages. With
  Collapsed Reply Threads on, the channel window now asks Mattermost for root
  posts only; replies stay with their thread.
- Fixed: a Collapsed Reply Threads setting changed in Mattermost was never
  read; Waggle asked for it at a route that does not exist and fell back to
  the server default.

### Under the hood

- The release scripts accept the same-day `.N` tag suffix `docs/deployment.md`
  prescribes; `v2026.9.21.1` would have failed the release job and never
  deployed.

## [v2026.9.21]

### Postvak

- Fixed: an empty Postvak for anyone in more than 60 channels. Mattermost
  pages `/users/me/channel_members`, and the client read only the first page.

### Under the hood

- `docs/deployment.md` says how to scale to zero on ZAD: there is no replica
  count, only the "Deployment slapen" button, which the CLI does not expose.

## [v2026.9.20]

### Note when rolling out

- **This release logs every user out.** The production session cookie is
  renamed to `__Host-waggle_session` and the old name is no longer read, so
  every existing session ends at deploy.
- `WAGGLE_COOKIE_NAME` is now `WAGGLE_COOKIE_NAME_BASE`; the old variable is
  ignored, so move a value set there.
- **Not rolling-safe.** The migration renames the `track` value `inbox` to
  `todo`; during a rolling deploy the old pod still writes `inbox` into a
  column that no longer accepts it. Scale the backend to zero replicas, let
  the migration run, then start the new image. There is no in-place rollback.

### Pagina: Postvak

- `/` is now the Postvak: your unread Mattermost channels, one row per channel,
  the threads inside it counted in. Channels you only follow along with go to
  "Meelezen" (`/meelezen`, `g m`), between "Nog te doen" and "Leeslijst".
- A row expands into one chronological stream, opening at your first unread
  message; a thread is one darker block with its replies indented. "Toon
  eerdere berichten" pages back through read history up to 200, and further
  unread messages load as you reach the end.
- Reading marks nothing read. "Tot hier gelezen" covers only what passed the
  viewport, bounds the channel and each thread on their own, says what it
  leaves ("3 blijven ongelezen") and can be undone. There is no "alles
  markeren als gelezen".
- Hover or focus a message for its action bar. "Antwoord" opens the card
  composer inline - formatting, bijlagen, @-mentions, thread or channel,
  scheduling - and the emoji button reacts straight away. Neither makes a card:
  a reply shows up in "Uitgaande post" and nowhere else.
- The message menu puts it on a list ("Doe nu", "Backlog", "Bubble up" with a
  time, or the leeslijst) or opens it in Mattermost. Listing it saves it in
  Mattermost too, and reuses the card it already had, including a finished one.
- By keyboard: `j`/`k` walk the rows and everything an open row shows, `r`
  answers the focused message, `m` opens it in Mattermost, Escape closes the
  reply field. `→`/`←` step into and out of a row too long to walk. The
  shortcut list is regrouped by what has focus rather than by page.
- A Meelezen channel you are named in also appears in the Postvak while the
  mention is unread, and stays in Meelezen too.
- Every channel lands in the Postvak; one you muted in Mattermost starts in
  Meelezen. The row's menu ("Berichten afleveren in") moves it either way, and
  resetting hands the choice back to your Mattermost sidebar.
- A row names its team beside the channel, with the team's logo or its
  initials: every Mattermost team has a Town Square, so the channel name alone
  identifies nothing.
- With more than one linked server both pages get a tab bar: "Alle servers",
  which groups rows per server, plus one tab per server with its unread count,
  remembered per browser. "Groepeer Postvak en Meelezen per team"
  (Instellingen, off by default) groups by team instead.
- A message is drawn by the same component a card uses, attachments and all,
  and one you wrote yourself no longer counts as unread.
- Without a linked Mattermost account the Postvak and Meelezen now show the
  "Welkom bij Waggle" block instead of a one-line hint: `/` is the Postvak, so
  it is the first thing a new account sees. Its text no longer says "bewaarde
  berichten", which described only Nog te doen.

### Pagina: Nog te doen

- The Inbox is now called "Nog te doen" and lives at `/nog-te-doen`.

### Menu

- The "Menu" button stays in the header row and scrolls away with it at every
  width, without a frame: nothing floats over the page anymore.

### Fixed

- A card showed its team's URL slug ("digitale-overheid") instead of its name
  ("Digitale Overheid").
- A scheduled message no longer fails for good when its Mattermost server
  cannot be reached at send time. A refused base_url (the SSRF guard also
  refuses a name that does not resolve) or an unreadable token now takes the
  backoff-retry path instead of settling as "geen Mattermost-account
  gekoppeld"; an unreadable token used to leave the row stuck in "sending"
  until a restart failed it. A send that does run out of retries now names
  which of the two it was, instead of always blaming an unreachable server.
- A permalink to a DM or group message pointed at `/pl/{id}`, which is not a
  route - Mattermost read "pl" as a team name and showed its team-not-found
  page. It goes through `/_redirect/pl/{id}` now.
- The composer toolbar no longer drops the emoji button onto a second row. Its
  overflow breakpoints were narrower than the buttons actually measure, so the
  Postvak's inline composer (600px of toolbar, 610px of buttons) wrapped instead
  of collapsing a group; the numbers are now measured, per toolbar variant.
- Two Postvak rows from different Mattermost accounts could share a `kind-id`
  key, which gave Vue duplicate keys and lit up two rows at once during the
  tour. A row's identity now leads with its account id.

### Security

- A live session is re-checked at Keycloak every five minutes
  (`WAGGLE_OIDC_REVALIDATE_INTERVAL_SECONDS`), so a disabled or deleted user
  loses access without waiting for the cookie to go idle - Keycloak sends no
  back-channel logout for that. Login now asks for `offline_access`. A Keycloak
  outage is tolerated for a day (`WAGGLE_OIDC_REVALIDATE_GRACE_SECONDS`) and
  never ends a session.
- Failed security events reach the audit trail: a refused login, the outcome of
  a back-channel logout, and use of `waggle rotate-keys`.
- Refusals a caller can repeat at will - a rejected Origin, a rate-limit hit, a
  stale session cookie, an SSRF-blocked URL - are logged but never audited: a
  flood must not write a row per request.
- `audit_events.ip_hash` is now an HMAC under its own HKDF domain
  (`waggle-iphash-v1`) instead of a hash over the raw secret. Existing rows keep
  the old digest and stop correlating; the raw addresses to re-hash them were
  never stored.
- Audit retention is now per kind of record: use of a system utility is kept
  180 days (`WAGGLE_AUDIT_UTILITY_RETENTION_DAYS`, BIO2 8.18.02), everything
  else stays on 90. `docs/security.md` records the reasoning and lists which
  logs we generate.
- The SSRF guard on a Mattermost server URL checks every resolved address of
  both families, so an IPv6 literal (`https://[::1]/`) no longer slips past.
  A hostname that does not resolve is refused, and carrier-grade NAT, NAT64,
  6to4 and Teredo are named explicitly.
- An hourly `session_purge` loop deletes `oidc_sessions` rows idle longer than
  the session-cookie window, so an abandoned login no longer keeps its
  encrypted Keycloak tokens at rest.
- The session and PKCE-state cookies carry the `__Host-` prefix in production,
  so a sibling on the shared parent domain can no longer plant one of the same
  name. Development keeps the bare name, which plain HTTP forces.
- The channel and team name cache is keyed per account, not only per server: a
  shared key answered a private channel's name to any caller that reached the
  cache. The account part is an HMAC under a new `waggle-cachekey-v1` domain.
- Outbound URLs no longer reach the pod log: `httpx` and `httpcore` log at
  `WARNING`, and an HTTP error is sanitised before it is logged and redacted
  in the traceback.
- `docs/security.md` records what the client address is worth: the ZAD router
  passes a client-supplied `X-Forwarded-For` through unchanged, so the audit
  origin is an indication rather than evidence and the pre-login rate limiter's
  IP fallback can be rotated around. Raised with the platform team.
- A failed login no longer writes an audit row per attempt: the throttle keys
  on the reason instead of the client-supplied origin, which was rotatable. The
  row that does get written now carries how many occurrences it stands for and
  how many distinct origins they came from, per process. The addresses are not
  recorded: the caller picks them, so one could name an uninvolved third party.
- `POST /api/auth/backchannel-logout` refuses an implausible token (wrong
  issuer, missing `events`/`jti`, a `nonce`, a stale `iat`, an oversized body)
  and a replayed `jti` before it verifies any signature.

### Under the hood

- Seven more ruff rulesets on the backend: `PLE`, `PGH` (no bare `noqa` or
  `type: ignore`), `T10`, `RSE`, `ISC004`, `PERF` and `FURB`. Fifteen findings,
  one of them real - a `.replace("Z", "+00:00")` that `fromisoformat` handles
  by itself - and no rule suppressed to get there.
- Fixed: the `JS SCA (npm audit)` job went red on about 2% of all runs, because
  npm does not retry the POST its audit endpoint needs. It retries now, unless
  npm actually returned a report - a finding still fails on the spot.
- The ruff pre-commit hooks run `uv run --project backend ruff` instead of a
  pinned mirror that sat eight minor releases behind `pyproject.toml` - CI
  lints with the version `just lint` uses. Renovate's pre-commit manager is
  opted into, so the remaining hook pins stop freezing.
- A released `## [vX]` changelog section is frozen: CI compares every tagged
  section against `git show <tag>:CHANGELOG.md` and fails on a difference. The
  Forgejo release is generated at tag time, so an edit afterwards left the
  published notes and the file disagreeing with no warning anywhere.
- Fixed: the `release-scripts` CI job failed whenever a second run checked out
  the workspace mid-test. The section tests read a snapshot of `CHANGELOG.md`
  instead of the file under them, and the retry that papered over it is gone.
- Scheduling a message is 120 an hour rather than 30, on the card route and the
  Postvak one alike, and a thread's messages 120 a minute: expanding one row
  spends a request per thread in it.
- Renovate keeps marked behind dashboard approval while
  [markedjs/marked#4098](https://github.com/markedjs/marked/issues/4098) is
  open: every new release stays listed there, without a weekly PR that our own
  regression test is only going to fail.
- CI runs on node 24, like the frontend image. Renovate dropped the `setup-node`
  bump silently: its digest pin now covers actions only, not `node-version`.
- The session cookie is an OpenAPI security scheme (`SessionCookie`), so a
  generated client can see that authentication exists. A test asserts which
  operations are public.
- The axe-core e2e gate now runs the full default ruleset (WCAG 2.0/2.1 A and
  AA plus best practice) on every route, instead of three named rules. Measured
  clean on all of them; the narrower set was hiding what it did not check.
- `GET /api/mm/team-image/{team_id}` proxies a team logo with the stored token,
  like the avatar route, but only for a team you are in. A team without a logo
  answers 404, never a placeholder: the caller needs the error to fall back to
  initials.
- `POST /api/mm/reactions` and `DELETE /api/mm/reactions/{post_id}/{emoji}`
  react to a message without a card: account-scoped, with the same
  membership-before-lookup check as the rest of the Postvak.
- `POST /api/mm/reply` and `POST /api/mm/reply/scheduled` send a Postvak reply
  now or later, without a card. The thread root travels on the outgoing row in a
  new nullable `root_id`, which is what a scheduled reply needs at fire time; a
  card row still resolves its root from the card. See WDR-0011.
- New `/api/mm/unread` endpoints back the Postvak: one row per unread channel,
  carrying the threads inside it, their counts and its sidebar-seeded priority,
  the unread window of a channel or thread, and the two bounded read-cursor
  writes. A channel id in a
  request is checked against the caller's own memberships before any lookup;
  rendering never marks anything read.
- The Postvak listing reuses the composer's 300-second per-account cache for the
  team list, sidebar categories and group names: a poll costs 10 Mattermost
  calls instead of 36 for a five-team account, which keeps a shared MM rate
  limit out of reach.
- `POST /api/cards/from-post` promotes a message. It saves the post in
  Mattermost before inserting the card, because an active card outside the
  saved list is auto-completed by the next sync run, and unsaves again when the
  insert fails. On conflict the existing card is revived rather than left
  alone: a no-op would strand another saved post on every repeat promote.
- A Mattermost card leaving "Voltooid" is saved in Mattermost again, which
  closes a gap that predates the Postvak: completing a card unsaves it, so
  dragging it back out left Waggle showing work whose source side was gone.
- `PUT` and `DELETE /api/mm/unread/triage` store and clear a per-channel triage
  override in the new `triage_rules` table. Absence of a row is meaningful, so a
  rule is only ever written where the user disagreed with the sidebar;
  resolution reads channel rule, team rule, sidebar seed, feed. The rules
  travel in the export bundle.
- Postvak rows for a DM or group conversation carry the participants' user ids,
  so the page can draw their avatars. They come from the lookups the row's name
  already needed, at no extra Mattermost call.

## [v2026.9.19]

### Composer

- Bold no longer flickers while you type it: a space before the closing `**`
  moves outside once you leave the word, and bolding a selection leaves a
  trailing space out.
- The caret sits on the insertion point instead of over the next letter, and
  against the URL at the end of a link; the open-link badge is one character
  you step over.
- Fixed: quotes line up again. Wrapped lines align with the first, the indent
  follows the depth with or without a space after `>`, and a quote past the
  first 3000 characters gets its left bar.

### Fixed

- Text after an empty nested quote (`>>` on its own line) disappeared from a
  rendered message; marked is pinned to 18.0.8, the last release without it.
- Video previews play in production again: the nginx CSP had
  `media-src 'none'`, now `'self'`. A test holds `default.conf` to what the app
  needs.

### Under the hood

- Images are published to `ghcr.io` too and ZAD deploys from there, since
  code.overheid.nl grants anonymous callers no pull scope. Every deploy first
  checks the images are anonymously pullable.
- A push to `main` deploys its `:<sha>` image to a ZAD staging deployment.
- Fixed: ZAD deploys hit GitHub's API rate limit now and then; the deploy jobs
  pin uv for `zad-actions`.
- NLDD design system 0.8.90. Field errors moved to `nldd-validation-list`, as
  `nldd-form-field-error-text` is gone.
- CI: e2e runs on two workers with a 60s test timeout; backend test output is
  quieter.
- Dependency bumps: uv 0.12.17, Renovate 44.103.2, zad-actions 4.2.0, node
  24.21, nginx-unprivileged 1.31.6 and fresh python, postgres and keycloak
  digests; backend authlib 1.8, alembic 1.20, cachetools 7.2, uvicorn 0.53,
  sqlalchemy 2.0.54, cryptography 50.0.1, pydantic 2.13.5, ruff 0.16.8, ty
  0.0.82; frontend vue 3.5.43, vue-router 5.3.1, @tanstack/vue-query 5.103,
  dompurify 3.4.15, markdown-it 15.0.2, Playwright 1.63, vitest 5, vite 8.3,
  eslint 10.11.

## [v2026.8.17]

### Replying in the thread or in the channel

- The chevron next to "Verzend" opens one panel: the destination (thread or
  channel) above the scheduling options. The button then reads "Verzend in
  kanaal", and the choice returns to the thread every time.
- "Markeer kaart als voltooid na verzenden" now applies to "Verzend" too, not
  only to a scheduled send. The card completes once the send has gone out, so a
  failure or an undo leaves it open.
- A scheduled message keeps its destination, and Uitgaande post names it.
- A channel is named in words rather than with a sigil: "In kanaal Town
  Square", "Aan @noor". The card breadcrumb drops its "#" too, so a
  screenreader hears "kanaal X" instead of "#x".
- Fixed: Escape in the scheduling popover closed the whole card.

### Preview for text attachments

- A markdown attachment opens in a preview instead of downloading, with a
  "Weergave"/"Broncode" switch.
- Other text files (.txt, .csv, .json, code, logs) open straight in the source
  view, syntax-highlighted where a grammar exists. Classified on the extension
  too, because Mattermost reports many of them as octet-stream.
- Above 1 MB the preview asks first and names the size; past 5 MB it fetches
  only the beginning, so a big file is never transferred whole.
- HTML, PDF and text previews now share one window instead of three
  hand-rolled ones.

### Cards load faster, and show a skeleton

- A loading card shows placeholder bars instead of a half-filled card, and its
  quick actions and status tags wait for the message.
- Takes it longer than a second, an activity indicator covers and dims the
  list. Both follow NLDD's loading guidelines, which rule out a shimmer.
- A message that fails to load says "Bericht kan niet worden geladen" instead
  of waiting on skeleton bars forever; the card's actions stay usable.
- Channel and team labels come from two collection endpoints instead of one
  call per channel: four round trips per linked server, whatever the number of
  cards. A few hundred cards took over ten seconds to paint before.
- Those labels are now cached for an hour across requests; the old per-client
  cache never hit, because the client is built fresh per request.
- Fixed: a Mattermost token expiring during team lookup read as a server error
  rather than a token problem.

### Reading the messages around a card

- Opening the panel no longer hides the message you were reading.
- One centred "Berichten laden..." indicator instead of a spinner and a label
  scattered across the width, and the panel settles once instead of twice.
- A load-more button names its direction while it loads instead of shrinking to
  "Laden...".

### Under the hood

- An unreachable Mattermost no longer costs one hanging avatar request per
  author: the first failure is remembered for a minute, the timeout drops from
  15 to 3 seconds, and an upstream failure reads as 502 rather than 500.
- An avatar reply that is not an image is refused rather than replaced by a
  transparent pixel, which showed as an empty circle where initials belong.
- The dev Mattermost mock is installed at startup instead of being reached for
  per request: `waggle` no longer names `devtools` in the request path.
- The mock can fake a per-call latency (`WAGGLE_DEV_MM_MOCK_LATENCY_MS`),
  answers `posts/ids` for ids it never created, serves `/users/me/channels` and
  honours `Range`.
- The dev seed writes refs-only cards like production, instead of a snapshot
  nothing reads that showed as one repeated message on every card.
- Renovate 44.31.0; fresh nginx-unprivileged digest for the frontend image.

## [v2026.8.16]

### Note when rolling out

- The migration converts `cards.source_data`, `cards.notes` and
  `outgoing_posts.content` to encrypted bytea in place. Not rolling-safe:
  stop the old pod before the new one boots, and take a database backup
  first - reading the converted columns afterwards requires the
  `WAGGLE_SECRET_KEY` the migration ran with.
- A second migration then strips the message, author and attachments out of
  `cards.source_data`. One-way by design: the downgrade cannot put them back.

### Link a channel with ~

- Typing `~` offers your channels, most recently linked first, and inserts a
  reference to the one you pick.
- Channels from your other teams are in the list too, marked with their team.
  They get a full link, because Mattermost only resolves a `~name` inside the
  team of the message.
- `@` in a new message without a recipient now says "Kies eerst een kanaal bij
  Aan" rather than inviting you to keep typing.

### Release notes in the app

- Returning users get a "Nieuw in Waggle" banner above every page, folded shut,
  listing the releases they missed by date. Dismissing it is permanent and
  follows the account, not the browser.
- Every missed release is in that one expand. A button underneath fetches the
  releases before them, one at a time.
- Notes are Dutch markdown per release in `frontend/src/content/releases/`; a
  release without a file shows no banner, and a new account sees nothing. The
  release job fails while `unreleased.md` has not been renamed to its version.

### Under the hood

- Message snapshots, notes and outgoing drafts are encrypted at rest:
  Fernet under two new HKDF domains, covered by `waggle rotate-keys`.
- A card stores references only - post, channel and permalink. The message,
  author and attachments come from Mattermost per request, so an edited post
  no longer needs a resync and nothing of it sits in the database.
- A card whose post Mattermost no longer has reads "Bericht is niet meer
  beschikbaar in Mattermost" and keeps its status, planning and notes. If the
  fetch itself fails, the list says so once, with "Opnieuw proberen".
- Cache and log hardening: API responses default to no-store, attachments cache
  only as inline images for an hour, typed search text moved from URLs into POST
  bodies, and the production access log is off.
- Error paths stopped echoing content: database errors hide bind parameters,
  422 responses drop the submitted input, the rate limiter logs a hashed key.
- Logout clears the browser's cache and storage (`Clear-Site-Data`) plus
  localStorage traces; `sync_logs` age out after 90 days.
- The pod writes its own scrubbed request log (status, duration, pseudonymous
  user/session ids; no IPs or query strings) and sessions record
  `last_seen_at` for incident reconstruction.
- NLDD design system 0.8.82. Enter submits the account forms again, the
  retention dropdowns are now named by the label above them instead of by a
  summary that shared no words with it, and the import success notice is an
  `nldd-banner` rather than a hand-rolled one.
- Postgres 17 digest bumped to `e384114`.

## [v2026.8.15]

### The composer edits markdown as text

- Reply, new message and notes run on the design system's editor instead of
  Tiptap. You edit the markdown itself: the syntax shows on the line you are on
  and is hidden elsewhere, the ``` of a code block included.
- Tab nests a list item and indents inside a code block, Shift+Tab reverses it,
  and Escape leaves the field before a second Escape closes the window.
- A long message keeps the toolbar and the send button in view: the typing
  surface grows to twenty lines, then scrolls.
- The link bar lost its "Openen" button - the editor shows one beside the link
  the cursor is in.
- Fixed along the way, most visibly: the reply box had no accessible name,
  pasting a screenshot over selected text deleted the text, the emoji list and
  picker opened off screen on a scrolled page, and Escape from the link bar's
  buttons closed the whole card. The rest is in `git log`.
- The toolbar's line markers (list, task, quote, heading, code block) now work
  on an empty line, switch to another type, and put the cursor after the
  marker instead of in front of it.

### Menu and page titles

- The menu now sits behind a labeled "Menu" button: fixed top right on a wide
  screen, beside the wordmark on a phone. Its items are real links
  (cmd/ctrl-click opens a new tab), with the overview pages grouped under
  "Overzichten".
- The wordmark is a plain link to the Inbox above the page, and it scrolls
  away with the content.
- Inbox, Leeslijst and Instellingen have a visible page title, and the browser
  tab follows the page ("Inbox - Waggle").
- Every page shares one left edge: titles, search, cards and the settings
  sections all follow the design system's page gutter.
- The inbox tour lost its menu step, and no longer jumps while the banners
  load, ends on a click beside it, races through steps, or hides its card
  steps under the modal.

### Channel window

- Every root in the channel window now shows its reply count and unfolds in
  place - until now only the saved message's own thread did.

### Fixed

- Moving a card within its own list no longer drifts a slot off after half a
  dozen moves into the same spot: positions are now also redistributed on a
  reorder, not only when a card changes list.
- A card moved with the keyboard now scrolls fully back into view instead of
  stopping half under the fold.
- Text in a dialog is the content colour again instead of pure black or white.
  A native `<dialog>` carries the UA's `color: CanvasText`, which cut the
  document colour off above every overlay.

### Under the hood

- The composer has 21 props instead of 27, and the formatting toolbar gets its
  own tests.
- The app loads 39% less JavaScript (919 kB gzip to 556 kB), because the design
  system is imported per component instead of as one chunk; see WDR-0005.
- The Mattermost client now handles an unexpected response body the same way in
  `get_thread`, `get_post` and `get_channel_posts`. The first two coerced before
  they checked, which made the empty-thread branch unreachable.
- The pinned-trivy-binary variables are scoped to the SBOM job that uses them,
  so a `TRIVY_`-prefixed name no longer reaches the containerised filesystem
  scan, where it lands in trivy's own config namespace.
- CI downloads the pinned uv and trivy binaries with `--fail` and three retries.
  Without `--fail` an HTTP error was written to the tarball and reported as a
  checksum mismatch, so a rate-limited download looked like a tampered binary.
- The test schema is now keyed on the checkout as well as the xdist worker, so
  two worktrees running the suite against the same database no longer drop each
  other's tables mid-run.
- The synthetic dev users, the Mattermost mock, the passwordless-login routes
  and the synthetic-user bootstrap moved to `backend/devtools/`, which the
  container image does not copy; no dev-only code ships any more.
- The container build now asserts it: `import waggle` succeeds and
  `import devtools` fails in the built image.
- Dependency bumps: uvicorn 0.52.3, sqlalchemy 2.0.52, ruff 0.16.3, ty 0.0.72,
  the CodeMirror and Lezer packages, vue-tsc 3.3.10, typescript-eslint 8.67 and
  nanoid 3.3.18 (CVE-2026-67213), plus the CI images (uv 0.12.5, trivy 0.74,
  renovate 44.30) and the Postgres 17 digest. Tiptap is gone as a dependency.

## [v2026.8.11]

### Channel context around a saved message

- A saved message now offers "Toon eerdere en latere berichten", directly above
  "Antwoord in thread": the messages around it in the channel, five per click in
  either direction. On request you can load more.
- A thread stays folded there: its root, the saved message under it when that is
  a reply, and one row that opens the rest in place - "Toon 12 antwoorden", or
  "Toon 11 andere antwoorden" when the saved reply is already on screen.
- A saved reply now appears under its root instead of loose in the timeline.
- Beside it sits "Toon de thread": the same thread without the channel around
  it. One of the two panels is open at a time.
- The saved message is marked by its outline alone; the extra "bewaard" tag is
  gone.
- Reactions work on any message in a card's channel.

### Keyboard shortcuts

- Move between screens with `g` then i/l/c/u/n/s (Inbox, Leeslijst, Concepten,
  Uitgaande post, Notities, Instellingen), and through a card list with `j`/`k`
  or the arrows.
- Act on the focused card: `v` completes it or marks it read, `d` sends it to
  "Doe nu", `l` to Backlog, `b` bubbles it up, `w` moves it to the other list,
  `r` replies and `m` opens it in Mattermost.
- Every status change can be undone for five seconds, with `z` or the button on
  the notice.
- Reorder a card with `Alt`/`Option` and an arrow key: the keyboard route to
  what dragging does.
- Inside an open card, `j`/`k` step to the next and previous one without closing
  it, and the status keys move on by themselves.
- `Cmd`/`Ctrl`+`Shift`+`Enter` opens the schedule popover from a composer,
  beside send.
- `?` lists every key. "Sneltoetsen met lettertoetsen" in Instellingen switches
  the letter keys off; arrows, Tab, Enter and Esc keep working.

### Instellingen

- A failed server save now puts the message on the field that caused it, instead
  of in one banner under all three.
- A base URL that is refused or unreachable used to report "Token is ongeldig"
  on a token that was fine. Those three failures shared one message and are now
  told apart.
- The recovery code in the import wizard is a normal field, and a code that does
  not decrypt says "De herstelcode klopt niet." at the field itself.
- In "Account verwijderen", the e-mail field says why the button is disabled.
- "Thema" and "Sync-interval" are radio buttons instead of dropdowns, so every
  option is visible without opening anything. "Sync-interval" is down to three
  steps: "1 minuut", "5 minuten" and "1 uur".
- A failed save in Voorkeuren or Automatisch opruimen can be retried with
  "Opnieuw proberen".
- "Opslaan..." sits beside the setting you changed, and only appears when a save
  takes longer than a second. Without a connection it says "Wachten op
  verbinding...".

### Smaller improvements

- A channel reference now reaches Mattermost as `~town-square` instead of
  `\~town-square`, so it autolinks again. A doubled `~~` stays escaped.
- A task list no longer gains a blank line between its items, so Mattermost
  renders it tight.
- Sending, scheduling, saving a draft or uploading an attachment used to surface
  the raw server message ("card not found"). Those are Dutch sentences now.
- The "Wacht op verzending" section is gone from Inbox and Leeslijst: scheduled
  messages live on Uitgaande post, so they were listed twice. The red notice for
  a failed send stays on both pages.
- Hints that sat on the native `title` attribute are now `nldd-tooltip`: they
  appear on keyboard focus as well as hover, and a screen reader announces them.
  Where a hint only repeated the control's own label it is gone.
- The send hint names the key your own system uses ("⌘ + Enter" on a Mac,
  "Ctrl + Enter" elsewhere) and says nothing on a phone, where you cannot press
  it. The "…" in a source path and the add-reaction button say what they do.

### Fixed

- The sync-status endpoint showed every user the last sync time, status and
  error message of whoever synced most recently, instead of their own: it
  depended on the logged-in user but never scoped the query to them.
- The scheduled-post routes accepted a draft id and acted on it: editing one
  through that route replaced the draft's text and stamped a send time onto a
  row nothing ever sends. Those routes now answer "niet gevonden", as they
  already did for someone else's message.
- A thread message whose Mattermost timestamp is missing or unreadable no longer
  jumps to the top of the thread, and no longer fails the whole request.
- Someone who set only a nickname in Mattermost is now shown by that nickname
  everywhere; the thread view used their bare username. Cards already saved keep
  the name they were stored with until the next sync.

### Under the hood

- A rate-limited response now carries `Retry-After` and `X-RateLimit-*`, so a
  client can wait the right number of seconds and slow down before it is refused
  at all.
- All 22 rate-limited operations declare their 429 and name their budget; a test
  reads the limits back out of the limiter, so the next one cannot arrive
  undocumented.
- The API reference now lives at `/api/docs`, where a deployment can reach it,
  renders without a CDN, and describes all 60 operations in eleven groups.
- The `/api` prefix is written once, in `API_URL_PREFIX`, and applied by one
  parent router instead of by each of sixteen. A route mounted outside it fails
  a test.
- `/api/health` is no longer in the OpenAPI document: it belongs to the load
  balancer, not to a client.
- The thread and channel-context endpoints, `/api/me/import`, `/api/config` and
  `GET /api/auth/me` publish response models, so their shapes are generated
  instead of hand-written on the frontend.
- A card's Mattermost payload (`source_data`) has a model too, with every field
  optional: older cards keep loading and a missing value is filled in on read.
  An import bundle is checked against it as well, so a wrong-typed payload is
  refused at import instead of breaking the card list afterwards.
- A Mattermost post whose `metadata` is not an object no longer fails the thread
  request, a non-string user id no longer fails the response model, and a
  non-string `mime_type` no longer fails a sync.
- Verifying a Mattermost token answers 502 when the server cannot be reached. It
  was 422, the same status as an invalid token, which is why one message covered
  both.
- The frontend's API types are generated from the OpenAPI document
  (`just gen-types`); CI fails when the committed file and the Pydantic schemas
  disagree. Two hand-written types were wrong: `CancellationReason` missed a
  value the backend sends, and `useSyncStatus` had no callers.
- The twelve closed value lists (card track, cleanup status, outgoing-post
  state, theme, retention period and so on) each live in one place now, read by
  the column, the API schema and a database CHECK alike. Ten value lists that
  were declared and never read are gone.
- Dialogs are now real browser dialogs. The shared modal shell is built on
  `nldd-window`, so the backdrop, the focus trap and focus restore come from the
  browser. Everything that has to float above a dialog moved with it, because
  the browser top layer cannot be reached by any z-index.
- The delete confirm in Instellingen moved onto that shell; the disconnect
  confirm stays on `nldd-modal-dialog` and now registers with the overlay stack,
  so the single-key shortcuts no longer stay live behind it.
- Three single-key shortcuts (`c`, `/`, `?`) each carried their own "is a modal
  open" check that missed a component's shadow root; it is one shared check now.
- Documentation is English: README, CHANGELOG, `docs/**`, CONTRIBUTING, SECURITY
  and the code of conduct. The interface stays Dutch. `publiccode.yml` gained an
  English description.
- Decisions that are expensive to reverse now live in `docs/wdr/` as numbered
  Waggle Decision Records, starting with the NL GOV OAuth deviation, the
  path-based ingress and the documentation language.
- `docs/deployment.md` is only a runbook again; the ZAD research moved to
  `docs/zad-platform.md`, its two go-live checklists became one, and the
  instructions for one release moved to that release's CHANGELOG section.
- Four documented instructions that no longer worked are corrected: `npx tsc`
  (which skips `.vue` templates), per-IP rate limits in SECURITY, the pre-Alembic
  schema flow in the PR checklist, and a HKDF domain table missing one of five.
- The frontend build was broken: markdown-it 15 imports a named `LinkifyIt`
  export that only linkify-it 6 has, while an npm override still forced 5.x. The
  hold was meant to last only until markdown-it moved, so it is lifted.
- The e2e suite drops its throwaway databases again. Each worker created one per
  run and never removed it; 76 had piled up, 641MB.
- The backend test job runs `pytest -n auto` again instead of a fixed six
  workers, so the worker count follows the machine it lands on.
- The backend runs on Python 3.14.7, with the container base image, uv and the
  security-scan image raised to match. The runtime image no longer ships pip.
- Dependency bumps: cryptography 50, pydantic-settings 2.15, alembic 1.19.1,
  ruff 0.16.2, ty 0.0.69, markdown-it 15, jsdom 30 and NLDD 0.8.79.

## [v2026.8.7]

### Note when rolling out

- **This release needed a stop-then-start deploy, not a rolling update.** The
  previous and the new version cannot sit on the same database at once: for as
  long as they run side by side, every user gets errors from the old version.
- Two check queries had to run against the production database first
  (identifiers and `cleanup_undo_state`); a migration stops on a row that does
  not pass.
- **An export from an older version may be refused on restore.** A bundle made
  on a SQLite installation contains timestamps without a time zone; the import
  now refuses those with `Input should have timezone info` (HTTP 400). Give the
  timestamps in the JSON a `Z` and the bundle imports again.

### Composing a new message

- You can now compose new messages and have them delivered to a channel or as a
  direct message to a person: pick a target, write your message with formatting,
  @-mentions and attachments, and send it straight away or schedule it. Open it
  through "Nieuw bericht" in the menu or with the `c` shortcut.
- A message you do not want to send yet is kept as a draft. You can work on
  several drafts at once; they live under "Concepten", where you reopen them. A
  failed scheduled message is picked up there too, to reschedule it.
- You discard a draft on the Concepten page, or by emptying it completely - the
  latter goes for a reply in a thread as well. You have ten seconds to undo
  that; after them the draft disappears along with its attachments.
- You can now include an attachment with a draft or scheduled message too;
  previously that only worked on a direct reply.
- In every composer the heading menu shows an icon per level, so you can tell
  Kop 1 through Kop 6 apart faster.

### Overview pages

- New pages Concepten, Uitgaande post and Notities (through the menu) collect
  your drafts, scheduled and sent messages, and notes in one place.

### Automatic cleanup

- Finished messages and completed or read cards are now cleaned up
  automatically if you want (90 days by default; configurable to off, 30, 90,
  180 or 365). Drafts and cards with a note always stay.
- For existing accounts the option is off by default. Those accounts get a
  one-off message offering to set it to 90 days.
- Attachments of cancelled and failed messages stayed on the volume
  indefinitely. That is fixed along with it.

### Scheduling and deferring

- Under "Zelf kiezen…" you now pick the date and time with a real calendar (with
  week numbers) and a selection wheel next to it, instead of two bare input
  fields.
- The schedule and snooze popovers can now be reached and operated with the
  keyboard; they were mouse-only dialogs that fell outside the focus trap. Focus
  moves into them on open and returns to the button on close, you step through
  the options with the arrow keys, and Escape closes only the popover, not the
  card underneath (WCAG 2.1.1).
- The API now refuses a timestamp without a time zone instead of turning it into
  UTC. A scheduled message submitted at `09:00` without an offset therefore left
  one to two hours late, depending on summer or winter time. The app itself
  always sent a time zone; this affects your own scripts, hand-edited import
  files and exports from an older version (see "Note when rolling out").

### Terms and welcome

- The terms page now shows when you accepted the terms, and you can always read
  them back through the Voorwaarden menu item.
- The welcome page stops after you accept the terms; you connect Mattermost in
  Instellingen (a banner points you there if no server is connected yet).

### Accessibility

- A new "Direct naar de inhoud" link at the top of every page: press Tab and you
  skip the menu. A screen reader now jumps straight to the content too.
- Focus stays inside an open modal: the focus trap used to overlook buttons in
  web components and the text editor (contenteditable), which let Tab escape to
  the background (WCAG 2.4.3).
- The `/` shortcut no longer opens the search bar while you are typing in an
  input field inside a web component (such as the Mattermost token field), nor
  behind an open card (WCAG 2.1.4).
- A reaction to a message now also tells a screen reader whether you gave it
  yourself; that was only visible through colour.
- The card detail modal marks the panel itself as the dialog instead of the
  backdrop layer, so a screen reader keeps to the right boundary.
- Instellingen now uses the same structure for a field everywhere: label, hint
  and error message come from NLDD. Hints are therefore actually read out; they
  used to be visible only.
- A failed save in Voorkeuren was completely silent and is now visible. A theme
  that could not be saved also reverts.
- The checkboxes in the import table are now named the same as their visible
  label ("Toepassen: Thema" instead of "Toepassen: theme"), so you can point at
  them with voice control.
- In "Account verwijderen" the focus now really jumps to the first checkbox;
  that was the intent but it did not happen. The email field no longer runs a
  spell check.

### Text and styling

- Text is bigger, more even and sits more loosely on the line. Messages,
  explanatory text, form labels and buttons were scattered across 10 to 16px
  while the page sits on 18px; they now follow the base, with a line height of
  1.5 instead of 1.125. Compact menus deliberately stay on 16px, the size NLDD
  itself uses for that kind of surface.
- Waggle has far fewer design tokens of its own: font sizes, spacing, corner
  rounding, font weights, shadows, focus ring and transitions now come from NLDD
  instead of from a separate set alongside it. Bold text is therefore slightly
  less heavy (600 instead of 700) and the smallest icons become 16px (they were
  12-14px).
- Corners and frames are consistent everywhere: cards, windows, menus and
  floating panels (scheduling, source path, "Aan") are equally round and get
  shadow and corner radius only, no extra hairline. Some menus and popovers were
  still square.
- Buttons, empty states, labels and initials discs now come from NLDD instead of
  from custom CSS. The buttons on cards, in the card detail and on the
  outgoing-post rows are therefore the same size everywhere, respond to the
  mouse in the same way and are all reachable with Tab; a broken profile picture
  falls back to the initials by itself. With that, nowhere in the app is there a
  hardcoded font size left.
- A few icons now carry the concept they mean: a video attachment showed an
  empty box and gets a play triangle, "Verzend nu" gets an arrow to the end
  instead of a rewinding clock, and Backlog gets its own icon so it no longer
  looks the same as Inbox.
- NLDD design system to 0.8.78: cards now have a border instead of a shadow, and
  error messages and separator lines in menus get more room.

### Fixed

- Waggle no longer uses RijksSans. Under the terms of the Dutch central
  government that font is reserved for government publications and for work
  commissioned by it; Waggle falls outside that. The app now uses the system
  font and no longer ships the font files either. JetBrains Mono (freely
  licensed) stays for code.
- Error messages are red again. They referred to a colour token that does not
  exist, which left 19 messages (banners, toasts, form errors, failed
  attachments) in ordinary text colour and dropped the red banner background
  entirely.
- The formatting of Mattermost messages now lives in one place. Six components
  each had their own copy of it, which had drifted apart: headings were missing
  on the inbox card, and the spacing differed per screen.
- The mouse cursor now follows the NLDD convention: buttons show the standard
  arrow; the hand is for links and clickable cards/rows. Previously this was
  mixed (one button showed a hand, another did not).

### Under the hood

- Waggle now runs on Postgres only; the SQLite option is gone. This enables
  time-zone-aware dates and database validation. A database URL other than
  `postgresql+asyncpg://` is refused at startup, and a URL from `backend/.env`
  works again.
- Identifiers are now real UUIDs instead of text that looks like one: the
  database validates them, compares them faster and stores them at half the
  size. A card's undo snapshot was text with JSON in it and is now a real JSON
  column.
- Nine unused Python packages removed from the backend image (50 -> 41). They
  still counted in the vulnerability scan, which can block a rollout over code
  that never runs. The admin commands `waggle generate-secrets` and `waggle
  rotate-keys` are unchanged.
- The backend container starts faster: the Python bytecode now sits in the image
  instead of being written out again under `/app` on every start (1.60 s ->
  0.68 s for loading the app; it makes the image 34 MB bigger).
- An attachment you upload now sits on the data volume while it is in flight
  too, rather than on the pod's own disk. That disk could fill up outside the
  view of the space check, taking the pod down with it; a full disk now gives
  the proper message instead of a server error.
- Parked attachments are now encrypted on disk (their own key domain), so a
  volume snapshot or backup does not give the content away.
- A new daily `retention_sweep` loop applies the retention periods per user and
  records only counts per category in the audit log (`retention_purged`).
- Logging has been merged into one central pipeline (structlog
  `ProcessorFormatter` on the root handler): structlog, stdlib and uvicorn logs
  all go through the same redaction and the same rendering (JSON in production).
  Previously structlog and uvicorn both bypassed the redaction.
- Redaction patterns widened: quoted/JSON forms (`"token": "..."`), all cookie
  pairs, OAuth query parameters (`?code=`/`&state=`), secret field names and
  traceback text are redacted too.
- The log level is configurable through `WAGGLE_LOG_LEVEL` (default INFO);
  stdlib INFO (CSRF blocks, audit events among others) did not appear at all
  before. Every request gets a `request_id` in all its log lines.
- Alembic no longer resets the logging config at startup: the in-process
  migration tore down the redaction handler and muted the uvicorn loggers on
  every boot (`fileConfig` now only runs for the standalone Alembic CLI).
- The build and the tests now raise the alarm on failures that used to pass
  silently: a vanished design token, a shipped RijksSans font, an icon name that
  no longer exists, an invalid value on an NLDD component (variant, colour,
  size) and an NLDD component that puts its padding back on the outside.
- CI is faster: the e2e job built the frontend twice and type-checked again what
  the frontend job already did, and now runs on three parallel workers with its
  own backend and database per worker (locally 76s -> 25s). The backend suite
  runs on a fixed number of workers instead of `-n auto`, which claimed the
  cores of the entire host and, alongside a second CI run, led to tenfold
  runtimes.
- Renovate now also bumps npm and Python dependencies within an existing range
  (`rangeStrategy: bump`). The default `replace` left `>=` floors and caret
  ranges on their old version, which meant routine updates (including in-range
  security patches) quietly stalled.
- Dependencies updated: fastapi 0.141.1, uvicorn 0.52.1, sqlalchemy 2.0.51,
  alembic 1.19.0, pydantic 2.13.4, structlog 26.1, tiptap 3.29.2, dompurify
  3.4.13, vite 8.2.0, typescript-eslint 8.66 and cryptography 50.0.0 (security
  advisory).
- CI toolchain updated: uv 0.12.1, trivy 0.73.0, node 24.19.0-alpine and a new
  nginx base image; the fail-closed sha256 pins for uv and trivy have been
  checked against the upstream checksums.
- Three unused accessibility packages removed; that saves 134 packages and four
  of the six high-severity findings in `npm audit`.
- All windows (compose, card detail, recovery code, shortcuts) now share one
  `Modal` component: overlay, focus trap, scroll lock, Escape, header and width
  live in one place instead of in four separate copies.

## [v2026.7.24]

### Improved

- Search now covers the notes on a card as well (alongside message text, author
  and channel).
- The "Voltooid" counter now shows the real total number of completed cards
  instead of at most the number loaded (which stalled at 50).
- The temporary "wordt opgeruimd" label on just-completed cards is gone: it
  asked for no action (the cleanup runs by itself) and flickered. If the cleanup
  does fail, the separate error message still stays.

### Fixed

- The counter on "Wacht op verzending" had an oddly framed box; it is now styled
  like the counters of the other sections.

### Under the hood

- Renovate now refreshes the `UV_SHA256`/`TRIVY_BIN_SHA256` pin itself on a uv or
  trivy bump (postUpgradeTask). Previously renovate bumped only the version and
  CI failed closed until the sha was updated by hand.
- Dependencies updated: `@nldd/design-system` 0.8.70, `@tanstack/vue-query`
  5.101.4 and the Keycloak and Renovate images.

## [v2026.7.21]

### Fixed

- The HTML attachment preview did not work in production: the SPA CSP
  (`frame-src 'none'`) blocked the sandbox iframe. Now `frame-src 'self'`, so
  the sandboxed preview loads.
- "Nieuw tabblad" showed the HTML source instead of the page and warned
  incorrectly. It now opens the sandboxed `?preview=html` (which renders
  correctly and cannot reach your session), without a warning.

### Under the hood

- Frontend CSP: `${OIDC_ISSUER}` removed from `connect-src`/`form-action` - the
  SPA talks only to its own backend, so the Keycloak origin was superfluous. The
  nginx config is now static (no more template/entrypoint substitution).
- Parked attachments now have an owner. Every read, write and delete action now
  names the owner, and a ceiling of 1 GB per user applies.
- The maximum file size is no longer guessed but asked of the Mattermost server
  (which hands it to every logged-in client). There were three constants in the
  code contradicting each other: Mattermost raised its own default from 50 to
  100 MB and one comment lagged behind.
- The SQLite database location now follows `WAGGLE_DATA_DIR`, so the db and
  parked attachments always sit on the same volume. A few unused config
  variables removed. (Production runs Postgres; this only affects the SQLite
  fallback.)
- The CI `release-scripts` job was flaky on the runner: the changelog check
  intermittently read an empty section. The test step now has a retry with
  diagnostics on a failed attempt.
- Dependencies and CI tooling updated: npm (dev) dependencies, various GitHub
  actions and the CI/container images (among others `setup-node` and `jest-dom`
  to v7, uv 0.11.30, `actions/checkout` 7.0.1 and rebuilt base images).

## [v2026.7.20]

### Attachments: file previews and larger tiles

- Non-image attachments are now larger tiles in a grid (with a type icon, the
  name at a readable size, the file size and a separate download button) instead
  of small chips.
- You play videos straight on the page in a modal player (with download); the
  file proxy now supports HTTP Range so you can scrub smoothly.
- You open PDFs in-page in a preview modal (with download + open-in-tab).
- HTML attachments (reports, for instance) open by default in a safe, sandboxed
  preview (scripts/charts work, but the file cannot reach your session).
  Downloadable separately, or - with a warning - openable outside the sandbox in
  a new tab.

### Onboarding

- Onboarding hints: a token hint on the token field and an 8-step inbox tour
  (menu, sections, quick actions, opening a card, thread, replying, status and
  actions, sending).
- The tour comes with an example message so there is always something to point
  at, even with an empty "Doe nu". It disappears as soon as you finish or skip
  the tour.
- Existing users with a connected server do not get the tour after the fact (a
  data migration).

### Improved

- Section icons now say what they mean: "Doe nu" is a flag (it was an eye, which
  in NLDD means "show"), "Voltooid" and "Gelezen" are an archive box and the
  reading list is a book - the same icon for the same concept everywhere.
- The status and action buttons in the card modal have the same icons as the
  sections they send the card to, and the status row is now in the same order as
  those sections: Doe nu, Nieuw, Backlog, Bubble up, Voltooid.
- The "Toon/verberg (concept) antwoord" toggle is gone; the reply composer is
  always open. That saves a click and a button.
- The notes editor gained links (with Cmd/Ctrl+K) and emoji, plus a task-list
  button. The task list is now available in the thread composer too (Mattermost
  renders `- [ ]` as a checklist).
- Formatting toolbar: the list types (bullet, numbered, task list) are now
  grouped, separated from quote and code block.
- The snooze icon (bubble-up) is now a timer instead of a moon; it fits "let this
  card come back later" more logically.
- Strikethrough, highlight and code block in the formatting toolbar now use
  native NLDD icons (`strikethrough` / `highlighter` / `code-block`) instead of
  custom inline SVGs, with a uniform icon size.

### Fixed

- The image lightbox sat under the top bar: clicking at the top left hit the
  navigation instead of closing the lightbox. It is now teleported to `body`,
  like the other modals.
- In a code block the first character was indented (inline `<code>` padding);
  now every line sits flush, in both the composer and the notes editor.
- The text indentation of the notes editor has been aligned with the thread
  composer.
- A link with a colon in the URL (a LinkedIn permalink, for instance) was shown
  as plain text; emoji shortcodes inside URLs are now left alone.
- In the reactor hover the name lines up neatly with the avatar again.

### Under the hood

- The backend for composing and scheduling a new message (to a channel or a
  person) is in place: data model, server-side target validation, a saved draft,
  and sending directly or scheduling. The composer follows later.
- Rate limits now apply per user instead of per IP (IP as a fallback), so a user
  behind a shared IP does not fill everyone's limit.
- A message that Mattermost definitively refuses (no access, channel gone, too
  big) now fails immediately with a clear Dutch explanation; temporary errors are
  retried.
- The outgoing queue can no longer send a message with another user's Mattermost
  token. `outgoing_posts` now has composite foreign keys to the owner's card and
  account, and the runner reads the sender from the row instead of from the card.
  Not exploitable, but the guarantee lived in a habit rather than in the schema.
- Logging out now ends the central Keycloak session too: the app navigates
  top-level to the end-session endpoint (RP-initiated logout) instead of through
  a fetch redirect, so the next login does not silently continue through SSO.
- Backchannel logout now has a rate limit (60/min in production).
- OIDC login keeps working during a Keycloak key rotation: on an unknown key id
  the JWKS is refetched immediately instead of failing for up to an hour.
- OIDC token validation hardened: an asymmetric-algorithm allowlist, `sub` and
  `exp` mandatory, and malformed tokens are refused cleanly instead of raising an
  unhandled 500.
- Production refuses to start without `WAGGLE_PUBLIC_HOST` when OIDC is on: the
  redirect and post-logout URL must not depend on the (spoofable) Host header. On
  ZAD this variable is already set correctly automatically.
- The dev-only endpoints (passwordless login, switching user, resetting
  onboarding) no longer exist in production: they are only registered when the
  dev flag is on.
- Alembic migrations are now tested: `upgrade`, `downgrade` and `upgrade` again
  on both SQLite and Postgres, with a check that the migrated schema matches the
  models. The test suite built its schema straight from the models, so a broken
  or missing revision stayed green.
- `click` to 8.4.2: 8.3.2 had an advisory (PYSEC-2026-2132), which set off the
  pip-audit gate on every PR. Transitive through `typer`.
- Renovate no longer offers linkify-it 6: that major drops the default export
  `markdown-it` imports, which breaks the build and all composer tests. Blocked
  until markdown-it follows.
- Renovate no longer offers TypeScript 7: `vue-tsc` crashes on it
  (`typescript/lib/tsc` no longer exists) and `typescript-eslint` requires
  `<6.1.0`. Blocked until both tools support 7.
- The frontend container build failed on `npm ci` (`Missing: emojibase@17.0.0
  from lock file`): the Containerfile did not copy `frontend/.npmrc` along, which
  made npm run there without `legacy-peer-deps` and reject the lockfile that was
  generated precisely with that flag.
- The file proxy serves HTML previews with a strict CSP (`sandbox allow-scripts`
  + no network) and `X-Frame-Options: SAMEORIGIN`, so a report renders but cannot
  reach your session or exfiltrate data.
- NLDD design system to 0.8.69: popovers and menus no longer flash briefly at a
  default position before being placed, and the page stays hidden until the web
  components have loaded (no flash of unstyled content).
- npm >= 11 pinned down (`engines` in `package.json` + Renovate `constraints`) so
  the lockfile does not skew again: npm < 11 throws `emojibase` out of
  `package-lock.json`, which made Renovate's lockfile maintenance abort
  (`lockfile-error`) and thereby blocked the dependency PRs.
- The `e2e` CI job no longer waits for `frontend-test`; it builds its own
  frontend and shares nothing with it. The jobs now run in parallel, which lets
  the longest CI step start earlier.
- Renovate config cleaned up: the `forgejo` platform, the Python group on
  `pep621` (the `uv` manager does not exist) and the duplicate regex manager for
  `zad-actions` gone.
- Dependency and digest bumps: TipTap 3.27.1 -> 3.28.0, linkify-it 5.0.2 +
  markdown-it 14.3.0 (npm overrides), uv -> 0.11.29, renovate image -> 43.259.2,
  dev Keycloak 26.6 -> 26.7, nginx-unprivileged 1.31.2 -> 1.31.3 and fresh digest
  pins for Postgres 17 and Python 3.14.6.

## [v2026.6.30]

### Improved

- Setting a card to Voltooid (or Gelezen) in the modal now closes the modal
  straight away, instead of marking it and leaving you to close it yourself.
- Scheduled send now offers "Vandaag 08:00" as a quick choice in the morning
  before 08:00, alongside "Morgen 08:00".
- The scheduled-send popover opens upwards (or scrolls internally) when there is
  too little room at the bottom of the screen, so it no longer falls out of
  view.

### Fixed

- The profile card of an @-mention now shows the avatar (the proxy URL was
  missing the required `account_id`); without an avatar the initials stay. The
  same fix applies to the @-mention autocomplete while composing a reply.
- The close button on that profile card closes only the card itself, not the
  underlying card modal as well.
- The thread show/hide button in the card modal shows an icon again (the old icon
  name no longer existed in the NLDD set).
- A `>` quote (and a lone `<`/`&`) in a reply arrived in Mattermost as an HTML
  entity (`&gt;`), which dropped the blockquote formatting; the markdown is now
  sent literally.

## [v2026.6.28]

### Editor improvements

- The reply composer and notes editor now have a formatting toolbar. The basis
  is a Paragraaf/Kop 1-6 dropdown, bold, italic, strikethrough, code, bullet
  list, numbered list, quote and code block, and links. The reply composer adds
  an attachment and emoji button. The notes editor adds underline, task list and
  highlight options.
- `Ctrl/Cmd+K` opens an inline link bar: type or paste a URL for the selection,
  or edit an existing link / remove it. No more `window.prompt`; the shortcut
  hint is platform-aware (Cmd on Mac, Ctrl elsewhere).
- Tighter horizontal margins so the editor makes better use of the available
  width.

### Reactions and custom emoji

- Hovering or focusing an emoji reaction now shows who reacted (avatar + name),
  with "Jij" at the top for your own reaction.
- Your own Mattermost emoji (custom emoticons) are now shown as an image, both in
  reactions and in message text; unknown codes fall back to `:name:`.

### Improved

- Importing: you now pick the file through a styled drop zone (drag or click)
  that shows the chosen filename and clearly marks an invalid file as an error,
  instead of the bare native file button.
- Home/End now jump to the first/last card within a section (Focus and the
  reading list), as a complement to the arrow keys.

### Fixed

- An open card modal (and the image lightbox) now locks the background scroll, so
  the page underneath no longer scrolls away.
- Sent/displayed messages now use the same calm heading scale as the editor (Kop
  1 modest, Kop 5/6 no smaller than body text) instead of the large browser
  default.
- A typed markdown link `[text](url)` was sent escaped (`\[text\](url)`) and
  arrived in Mattermost as plain text; it now becomes a real link as you type and
  is sent as clean markdown.
- Image previews in the Inbox and reading-list stream are shown again.
- The bubble-up popover opened out of view on a scrolled page (among others on a
  long card in the modal); it now sits correctly above the button.

### Design system refresh

- The reactor and mention profile popovers have been rebuilt on the NLDD popover
  component (consistent styling, top-layer positioning and light dismiss); the
  reactor list opens to the left below the badge.
- Status labels (draft/scheduled, the "Wacht op verzending" count, "Bubbled up",
  "Verschijnt over ...") now use the design system tag: more readable, AA
  contrast in light and dark, no more CAPITALS.
- Im/export show a loading indicator over the panel for actions longer than a
  second; the input is locked meanwhile. Short actions show nothing.
- Loading a thread now shows a loading animation next to the text.
- The "/" search shortcut appears as a keyboard hint in the menu (hidden on
  devices without a keyboard).
- On narrow screens the source breadcrumb on a card collapses to `… > channel`;
  the `…` opens the server + team in a dropdown. Long channel names truncate with
  an ellipsis, so the card actions no longer fall outside the card.
- The scheduled/failed message list stacks into a single column on narrow screens
  (time, message, actions below each other) instead of a fixed 3-column grid that
  pushed the content outside the card.

### Under the hood

- ZAD production is (re)deployed automatically on a CalVer tag through
  `release-and-deploy.yaml` (build -> release -> deploy; deploy only runs after a
  successful release). PRs run `test-build` (build + scan, no push), main pushes
  `:latest` through `publish-main`; the container build itself is a reusable
  workflow (`_container-build`). The ZAD deployment name is configurable through
  `ZAD_DEPLOYMENT_NAME` instead of being fixed in the workflow, and the ZAD
  deploy action is on v4.0.6.
- `package-lock.json` regenerated with npm 11 (the version in the CI container)
  so that the mandatory peer packages - `emojibase` and `vue-eslint-parser` - are
  back in the lockfile. An earlier recalculation under an older npm dropped them,
  which broke `npm ci` in the frontend image and the ESLint step.
  `vue-eslint-parser` is moreover pinned explicitly as a devDependency.
- NLDD design system 0.8.56 -> 0.8.63. Status labels and loading indicators now
  use `nldd-tag` / `nldd-activity-indicator` and the button variant
  `neutral-base`; the dark-mode tag fix comes along.
- Dependency and digest bumps: renovate image -> 43.245.0, Node 24.16.0 ->
  24.18.0, TipTap 3.26.0 -> 3.27.1, `@axe-core/cli` 4.11.3 -> 4.12.1, uv ->
  0.11.25, `actions/cache` v5 -> v6 plus digest bumps for dev Keycloak 26.6 and
  Postgres 17.
- Release notes now contain a clickable link to the container image per service
  (the image ref as link text to the package page).
- Renovate bundles updates into logical lanes: alongside npm / npm-dev / Python /
  nldd there is now a `container images` lane (postgres, keycloak, node, nginx)
  and trivy/uv are back with the CI lane. `prHourlyLimit` 2 -> 5. Security,
  digest rebuilds and majors stay separate PRs.
- Markdown sanitization tests run under jsdom instead of happy-dom; from 3.4.11
  happy-dom applies DOMPurify's allow lists incorrectly (block tags unwrapped,
  `class=` leaks through). Test-only, no browser regression; it unblocks the
  dompurify security bump.
- Renovate no longer bumps Postgres past major 17 (`allowedVersions <18`): ZAD
  runs on 17, dev compose stays equal until ZAD follows.
- Security bumps against published advisories, so the fail-closed pip/npm audit
  steps stay green. Backend: msgpack 1.1.2 -> 1.2.1 (GHSA-6v7p-g79w-8964),
  pydantic-settings 2.13.1 -> 2.14.2 (GHSA-4xgf-cpjx-pc3j) and joserfc 1.6.5 ->
  1.7.1 (CVE-2026-48990). Frontend: dompurify 3.4.1 -> 3.4.11
  (GHSA-cmwh-pvxp-8882), vite 8.0.10 -> 8.0.16 (CVE-2026-53571) and through npm
  overrides linkify-it 5.0.0 -> 5.0.1 (GHSA-22p9-wv53-3rq4) + markdown-it 14.1.1
  -> 14.2.0 (GHSA-6v5v-wf23-fmfq).

## [v2026.6.16]

### Connecting multiple Mattermost servers

- Many government organisations run their own Mattermost instance; you can now
  connect several servers at once, so messages from different organisations come
  together in one Waggle overview. A community server alongside works fine too.
  Every server has its own token, base URL and status; the settings show them as
  a list with per-server replace token, synchronise and disconnect.
- Give a server its own label; leave it empty and Waggle shows the host of the
  base URL as the name.
- With two or more connected servers, the breadcrumb on a card gets the server
  name first, so you can see which environment a saved message came from.
- Synchronisation is separated per server: an expired token on one server no
  longer holds up synchronising a healthy one, and the warning bar names which
  server needs reconnecting.

### @-mentions

- An `@name` in a saved message or thread reply now shows the real display name.
  A click (or Enter) opens a card with a photo, job title and a button to open
  the person in Mattermost. Works with mouse, keyboard and screen reader. An
  unknown or deleted user simply stays as `@name`.
- Recognition stays within the card's channel; names are only remembered locally
  for a short while and cleared on logout.

### Under the hood

Security & CI hardening:

- The image build gate (`trivy image` on the built artefact) now runs on every PR
  instead of only after merge: build + scan without push, so OS package CVEs are
  blocked before merge. The frontend runtime runs `apk upgrade` as part of that
  (just as the backend already did `apt-get upgrade`), so fixed base OS CVEs come
  along at build time instead of waiting for an upstream rebuild.
- trivy fs now also scans misconfigurations (Containerfile/compose) alongside
  vuln and secret, and SBOM generation has moved from syft to trivy - one CI
  dependency fewer.
- CI authenticates against ghcr.io (no more anonymous-pull rate-limit flakes on
  trivy/uv pulls). Renovate runs through a nightly Forgejo runner with OSV alerts
  and its own fast image-digest lane, so base image CVEs appear as a PR within a
  day. No automerge.
- nginx base updated to the patched digest with openssl 3.5.7-r0
  (CVE-2026-45447, heap use-after-free in `PKCS7_verify`, HIGH); that makes the
  trivy image scan gate green again.

Releases & CI infra:

- Releases are now created automatically on a CalVer tag: the release notes come
  from the matching CHANGELOG section, and the build deliberately fails if that
  section is missing or empty.
- Major version bumps for CI actions: `actions/checkout` v4 -> v6.0.3,
  `actions/cache` v3 -> v5, `actions/setup-node` v4 -> v6.4.0 and the frontend
  build image from `node:20` to `node:24.16.0-alpine`.
- CI reuses uv, npm, pre-commit and Playwright caches between runs; ~1-2 min
  faster per build and less network-dependent.

Dependencies:

- Backend Python 3.13 -> 3.14 (container, CI tests and lockfile); dev Postgres 16
  -> 17, equal to the engine on ZAD and pinned to a digest.
- Security bumps against published CVEs: cryptography 46.0.7 -> 49.0.0
  (GHSA-537c-gmf6-5ccf), python-multipart 0.0.28 -> 0.0.32
  (CVE-2026-53537/53538/53539/53540), starlette 1.0.0 -> 1.3.1 (PYSEC-2026-161,
  CVE-2026-48817/48818, including the accompanying deprecation fix), idna 3.11 ->
  3.15 (CVE-2026-45409) and cachetools 5.x -> 7.1.4. pip (dev tooling) 26.1.1 ->
  26.1.2 against PYSEC-2026-196, so the fail-closed pip-audit step stays green.
- Frontend: NLDD design system 0.8.44 -> 0.8.56 - import, export and
  account-deletion buttons show a loading indicator while running and ignore a
  second click (no more double actions). eslint 9 -> 10 (`no-useless-assignment`
  cleaned up three redundant initialisations), TipTap 3.22.5 -> 3.26.0 plus
  smaller bumps. `@types/dompurify` removed - DOMPurify has shipped its own
  TypeScript types since 3.0.
- Dev tooling and CI bumps: uv 0.11.14 -> 0.11.19 (including `UV_SHA256`), trivy
  0.70 -> 0.71, `@axe-core/cli` 4.11.2 -> 4.11.3 and Keycloak (dev) 26.0 -> 26.6;
  remaining CI images pinned to a digest.
- Frontend coverage visible through `@vitest/coverage-v8` (`just coverage` + a CI
  artefact; baseline 51%, no threshold).

## [v2026.5.18]

### Other

- Saved messages fetched before the avatar versioning feature existed show the
  real profile picture again instead of the initials fallback.
- The "Wacht op verzending" section heading now has the same text size as the
  other section headings, in both the inbox and the reading list.

### Under the hood

- Supply chain hardening: GitHub Actions, container base images and the security
  tools (trivy, syft, uv) in CI now always anchor on an immutable hash - never a
  bare version number again. Trivy and uv run as a digest-pinned container where
  possible; syft is verified against a sha256 recorded in the repo up front. If a
  hash differs, the build stops with an error. Renovate keeps the digests up to
  date. No visible change.
- The shared Mattermost client factory now validates the stored server URL
  against internal addresses, just as the avatar path did (defence in depth;
  existing accounts were not vulnerable). No visible change.

## [v2026.5.17]

### @-mentions in replies

- You can mention colleagues with `@` in a reply. Type `@` for a list of people
  from the card's channel - people you mentioned recently are at the top - or
  keep typing to search specifically. You may also type a full name with a space,
  so you can tell colleagues with the same first name apart. Only channel members
  are shown; if there are more than fit, the list says you can keep typing.
- If someone has no avatar, the list shows their initials. The list is fully
  keyboard operable and accessible to screen readers (a pinned heading, an
  announced status, a visible selection).

### Thread and card display

- Long threads stay readable: the original message no longer sticks to the top
  but scrolls along with the replies - a long message no longer pushes the
  replies away.
- The card detail view makes better use of the screen height and keeps a fixed,
  small margin on large screens instead of a lot of empty space.
- A clear separator line between the original message and the replies.
- Cards in the reading list have more breathing room on desktop and a more
  pleasant line length; the list and the detail view now have a consistent,
  readable width.
- The reading list now has exactly the same width as the inbox and the search
  field above it.
- The message in the card detail modal now breaks at roughly the same point as in
  the list.

### Mobile scrolling and dragging

- On iOS Safari the reading list no longer jumps to the top while scrolling, on a
  quick action (read or complete) or when reordering cards.
- Reordering cards by dragging no longer accidentally selects the text
  underneath.
- The page no longer shifts when the Safari address bar slides in or out.

### Other

- Emoji reactions now show Mattermost shortcodes correctly; the reaction button
  is more compact.
- The bubble-up status is determined server-side, which makes it more reliable
  around time zone and midnight boundaries.
- The avatar fallback in the reading list is more robust: no more shifting layout
  and no loose DOM manipulation.
- Bold and strikethrough now work with the Mattermost spelling too, with a space
  just inside the marker characters (`**word **`, `~~word ~~`); previously the
  characters stayed there literally.
- Bold text is set heavier, so it stands out more clearly.
- The "Wacht op verzending" icon now points forwards instead of backwards, and
  the button to copy the recovery code has gained an icon.
- The Waggle menu and, optionally, the search field now stay at the top of the
  screen while scrolling on Focus and the reading list.

### Under the hood

- The settings page now uses the same scroll and sticky mechanism as the other
  pages.
- The full-height page layout now lives in one shared class instead of being
  repeated per page. The same goes for the iOS-Safari-safe full-height style.
- The NLDD design system has been updated to 0.8.44; code blocks now use the
  JetBrains Mono typeface and a few icons have been redrawn.
- The separator line in the send button stays subtly visible in the disabled
  state, and the font family fallbacks in the tokens point at the correct names
  again (RijksSans, JetBrains Mono).
- If someone changes their Mattermost profile picture, we now show the new one
  instead of a stale one from the browser cache: the avatar URL now contains a
  version marker that changes along with the picture.
- Unused board/Kanban drag code (`useBoardDnd`) removed and the remaining Kanban
  references (outdated comments, an incorrect release note) cleaned up: the
  Kanban view is no longer on the roadmap and the code was not wired up anywhere.
  No visible change.
- Developer mode: a dev login button (only visible when synthetic auth is on) and
  a dev seed for realistic local test data, with hard protection against running
  against production. These dev tools are not in the production build. The norm
  for test data is now in the project documentation.
- The inbox and reading list now share a card and list implementation instead of
  two near-identical copies; display and behaviour are unchanged.

## [v2026.5.12]

First public release. A personal command centre for your flagged Mattermost
messages. Everyone who logs in through Keycloak gets their own, sealed-off
workspace; there are no roles or admin tooling.

### Organising your messages

- A focus overview with six sections - Doe nu, Wacht op verzending, Nieuw,
  Backlog, Later oppakken and Voltooid - plus a separate reading list for
  reference material.
- Drag cards between sections; your order is preserved.
- A "Nieuw" marker on messages you have not looked at yet.
- A detail view per card with the thread context, attachments, your notes and a
  reply field.
- Quick actions per card: pick it up now, finish it, defer it to later, make a
  note or reply.

### Mattermost integration

- Two-way synchronisation of your flagged messages: they are fetched, and when
  you finish a card the message is unsaved in Mattermost automatically (with
  automatic retries). The reverse holds too: remove the flag in Mattermost itself
  and the card is completed here.
- You can connect with a personal access token (preferred) or with your browser
  session cookie, for environments where tokens are switched off (Digilab among
  them).
- Tokens are stored encrypted.
- Automatic synchronisation on a configurable interval (1 to 60 minutes, every 5
  minutes by default).
- Avatars and files go through the server, so your Mattermost credentials never
  end up in the browser.
- View the full thread per card, with a reference to the original channel.

### Replying and scheduling

- A text editor with emoji and kaomoji suggestions.
- Adding and removing emoji reactions.
- Sending attachments along with a reply.
- Keeping a draft reply per card for later.
- Scheduling messages for later delivery, with a separate queue.

### Account and settings

- A settings page for your account, synchronisation, Mattermost connection,
  export and preferences.
- Exporting your own data and importing it again as an encrypted file, protected
  with a recovery key.
- Deleting your account, with a clear confirmation step.
- A dark and a light theme, and full keyboard operation.

### Login and session

- Logging in through Keycloak (single sign-on).
- Your session stays valid for up to seven days and is extended automatically
  while in use. After that you log in again without a password prompt, as long as
  your Keycloak session is still running.
- Central logout handling, so a session can also be ended from the outside.

### Under the hood

- Security: rate limiting against brute force, CSRF protection and security
  headers.
- An audit log of security-relevant events, kept for 90 days by default.
- A status banner in the interface when the server or Mattermost is unreachable.
- Postgres in production, SQLite for local development.
- Installable as a progressive web app (PWA).

[unreleased]: https://github.com/DigiGilde/waggle/compare/v2026.12.31...beta
[v2026.12.31]: https://github.com/DigiGilde/waggle/releases/tag/v2026.12.31
[v2026.12.22]: https://github.com/DigiGilde/waggle/releases/tag/v2026.12.22
[v2026.12.7]: https://github.com/DigiGilde/waggle/releases/tag/v2026.12.7
[v2026.11.15]: https://github.com/DigiGilde/waggle/releases/tag/v2026.11.15
[v2026.11.8]: https://github.com/DigiGilde/waggle/releases/tag/v2026.11.8
[v2026.11.1]: https://github.com/DigiGilde/waggle/releases/tag/v2026.11.1
[v2026.10.30]: https://github.com/DigiGilde/waggle/releases/tag/v2026.10.30
[v2026.10.28]: https://github.com/DigiGilde/waggle/releases/tag/v2026.10.28
[v2026.10.27]: https://github.com/DigiGilde/waggle/releases/tag/v2026.10.27
[v2026.10.26]: https://github.com/DigiGilde/waggle/releases/tag/v2026.10.26
[v2026.10.25]: https://github.com/DigiGilde/waggle/releases/tag/v2026.10.25
[v2026.9.28]: https://github.com/DigiGilde/waggle/releases/tag/v2026.9.28
[v2026.9.27.5]: https://github.com/DigiGilde/waggle/releases/tag/v2026.9.27.5
[v2026.9.27.4]: https://github.com/DigiGilde/waggle/releases/tag/v2026.9.27.4
[v2026.9.27.3]: https://github.com/DigiGilde/waggle/releases/tag/v2026.9.27.3
[v2026.9.27.2]: https://github.com/DigiGilde/waggle/releases/tag/v2026.9.27.2
[v2026.9.27.1]: https://github.com/DigiGilde/waggle/releases/tag/v2026.9.27.1
[v2026.9.27]: https://github.com/DigiGilde/waggle/releases/tag/v2026.9.27
[v2026.9.26]: https://github.com/DigiGilde/waggle/releases/tag/v2026.9.26
[v2026.9.25]: https://github.com/DigiGilde/waggle/releases/tag/v2026.9.25
[v2026.9.24]: https://github.com/DigiGilde/waggle/releases/tag/v2026.9.24
[v2026.9.23]: https://github.com/DigiGilde/waggle/releases/tag/v2026.9.23
[v2026.9.21.1]: https://github.com/DigiGilde/waggle/releases/tag/v2026.9.21.1
[v2026.9.21]: https://github.com/DigiGilde/waggle/releases/tag/v2026.9.21
[v2026.9.20]: https://github.com/DigiGilde/waggle/releases/tag/v2026.9.20
[v2026.9.19]: https://github.com/DigiGilde/waggle/releases/tag/v2026.9.19
[v2026.8.17]: https://github.com/DigiGilde/waggle/releases/tag/v2026.8.17
[v2026.8.16]: https://github.com/DigiGilde/waggle/releases/tag/v2026.8.16
[v2026.8.15]: https://github.com/DigiGilde/waggle/releases/tag/v2026.8.15
[v2026.8.11]: https://github.com/DigiGilde/waggle/releases/tag/v2026.8.11
[v2026.8.7]: https://github.com/DigiGilde/waggle/releases/tag/v2026.8.7
[v2026.7.24]: https://github.com/DigiGilde/waggle/releases/tag/v2026.7.24
[v2026.7.21]: https://github.com/DigiGilde/waggle/releases/tag/v2026.7.21
[v2026.7.20]: https://github.com/DigiGilde/waggle/releases/tag/v2026.7.20
[v2026.6.30]: https://github.com/DigiGilde/waggle/releases/tag/v2026.6.30
[v2026.6.28]: https://github.com/DigiGilde/waggle/releases/tag/v2026.6.28
[v2026.6.16]: https://github.com/DigiGilde/waggle/releases/tag/v2026.6.16
[v2026.5.18]: https://github.com/DigiGilde/waggle/releases/tag/v2026.5.18
[v2026.5.17]: https://github.com/DigiGilde/waggle/releases/tag/v2026.5.17
[v2026.5.12]: https://github.com/DigiGilde/waggle/releases/tag/v2026.5.12
