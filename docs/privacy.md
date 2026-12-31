# Privacy: what Waggle processes

What Waggle stores about whom, for how long and how it is protected. Intended
for whoever runs an instance and has to record it in the processing register
(GDPR art. 30) or weigh a DPIA. The organisation-specific half of such an
entry (controller, legal basis, hosting location, processor agreement) is not
here: it belongs to the operator, not to the software.

Keep this file in step with the code: a change that stores something new,
keeps it longer or moves it elsewhere updates it in the same PR. The security
mechanisms behind it are in [`security.md`](security.md).

## Purpose

A personal work overview on top of Mattermost. A user signs in with their work
account (OIDC) and connects their own Mattermost account with a token. Waggle
then turns the messages they saved in Mattermost into a to-do list and a
reading list, lets them add notes, and drafts, schedules and sends replies on
their behalf through that same Mattermost account. The Postvak and Meelezen
show the unread messages of the user's own channels; those are shown, not
stored. A background sync uses the token every 5 minutes, also while the user
is not signed in, until the account or the connection is removed.

## Data subjects

- **Users**: people with a work account at the identity provider and an
  account on the Mattermost server.
- **Others**: colleagues whose names, messages or attachments appear in what a
  user saves, drafts or sends. Waggle holds nothing about them beyond that.

## What Waggle stores

Every row belongs to one user (`user_id`), and every query is scoped to it.
"Encrypted" means Fernet, application-side, under a key of its own derived
through HKDF (`security.md`, "HKDF domain separation").

| Data | Where | At rest |
|---|---|---|
| OIDC subject and email address | `users` | Plain |
| Acceptance of the terms (version, time) | `users` | Plain |
| Login sessions: refresh, access and id token | `oidc_sessions` | Tokens encrypted; Keycloak session id and last-seen time plain |
| Mattermost server URL, user id, username, own label | `connected_accounts` | Plain |
| Mattermost token | `connected_accounts` | Encrypted |
| Saved messages: post id, channel id and name, permalink | `cards.source_data` | Encrypted |
| Notes on a saved message | `cards.notes` | Encrypted |
| Drafts and scheduled messages: text | `outgoing_posts.content` | Encrypted |
| Drafts and scheduled messages: where they go | `outgoing_posts` | Plain: channel, team and DM display names, Mattermost ids |
| Attachments of drafts, scheduled and sent messages | Volume (`data_dir`) | Content encrypted; file name, type and size plain (in `outgoing_posts.files`, a sidecar `.meta.json` and the file name on disk) |
| The user's placement of channels in the Postvak | `triage_rules` | Plain (ids only) |
| Preferences, including the retention choice | `settings` | Plain |
| Account and session events: sign-in, connecting an account (with the Mattermost username), export and import, sent attachments (with channel or post id), cleanup actions | `audit_events` | Plain, with a pseudonymous origin marker (HMAC) instead of an IP address |
| Sync runs: counts, status, error text | `sync_logs` | Plain |

Every reply or message a user starts typing is saved to the server as a draft
half a second later, whether or not it is ever sent. For replies in the
Postvak and Meelezen that holds since late October 2026; before, those lived
in the browser only.

The pod's own request log holds one line per API request: request id, method,
path, status, duration, the pseudonymous user and session ids and the origin
marker. No query strings, no raw address.

The origin marker is an HMAC of the client address under a key derived from
`WAGGLE_SECRET_KEY` (`waggle-iphash-v1`). It is pseudonymous, not anonymous:
whoever holds that secret can test a known address against it, and the IPv4
space is small enough to try every address. Treat it as personal data.

In the browser, `localStorage` holds a local copy of a card reply's draft and
the recent mention, channel and emoji lists. Logout and session expiry clear
them (`security.md`, "Mattermost data that passes through the backend").

## What Waggle does not store

- **The content of received messages.** A saved message is a reference; text,
  author, reactions and attachments are fetched from Mattermost per request
  and not written to the database. Two short-lived exceptions: the browser may
  cache inline images for an hour and avatars for a day, and the server keeps
  channel and team names in memory for up to 5 minutes.
- **Raw client addresses**, in the database or in its own log: both carry the
  origin marker above instead. Two places do see the address. The rate
  limiter keys a request without a session on it, in process memory only. And
  uvicorn's access log records it unless it is switched off, which the
  production image does (`--no-access-log`); a dev server or another way of
  running the backend logs it. The ingress in front of the pod and the
  identity provider keep their own logs, outside Waggle.
- **Typed text in URLs**: searches and mention lookups go in a request body,
  so the edge's access log does not record them. The one exception is a PDF
  preview's filename, in the URL of the tab a phone or tablet opens and of
  "Nieuw tabblad" (`security.md`). The pod's request line logs that path too.
- **Passwords**: there is no local login.

## Document previews

A user who opens a Word, ODF or PowerPoint attachment sets this in motion:
the backend fetches the file from Mattermost with the user's token and sends
its bytes to the converter component, which returns a PDF. The converter
receives nothing else: one file named `document.<ext>` (no original name, no
user, no account), no token. It keeps nothing beyond the request: the upload
lives in its own temporary directory for the length of the conversion and
there is no volume. The backend keeps nothing either: the source and the PDF
exist in memory for that request.

The PDF is held as a blob URL in the browser tab's memory only, never in the
HTTP cache, capped at 50 MB, so reopening the same file in that tab does not
convert again. It is dropped when the tab closes, on logout, and when the tab
finds the Waggle session gone. A linked Mattermost token that died does not
count. That is per tab: another open tab keeps its own PDFs until it closes or
finds the session gone itself.

Two log lines, in the pod log. Their own fields hold no file name, id or
address:

- `document_preview`: `outcome` (`ok`, the problem code, `disconnected`,
  `http-<status>` or `error`), `ext` (the office extension, or `other`), `size` (a bucket such as `<1m`, not the byte count),
  `queue_ms`, `convert_ms` and `converter_status` (the converter's HTTP status,
  if it answered).
- `office_download`: `ext` and `size` bucket, for a plain download of any of
  the ten office extensions, spreadsheets included.

Like every line they also carry the request context: `request_id`, `method`,
`path` and `origin` (the pseudonymous address marker). `path` holds the file id
and, for the phone tab and "Nieuw tabblad", the file's real name as `.pdf`. The
in-modal fetch uses `voorbeeld.pdf`. The pod's `request` line for the same call
logs that path with the pseudonymous user id under the same `request_id`. So
the lines are pseudonymous, not anonymous: the file id and the name tie a
preview to a user. They are operational telemetry for running the service, not
a record of processing, and Waggle does not present them as a Logboek
Dataverwerkingen.

The converter's own log is the platform's, like the pod's, and lasts as long
as the platform keeps it.

## Recipients

- **The Mattermost server** the user connected: Waggle reads from it and
  posts to it on the user's behalf, including scheduled messages sent later
  without the user present. Waggle does not restrict which server: a user can
  enter any URL, so where the data goes depends on that choice.
- **The identity provider** (Keycloak): sign-in, session revalidation and
  back-channel logout.
- **The hosting platform** that runs the pod, the database and the volume.
- **The document converter**, a component on that same platform, in production
  only: it receives the bytes of an attachment the user previews (see
  "Document previews").

Waggle sends data nowhere else: no analytics, no third-party error reporting,
and the page loads nothing from another origin (its CSP allows `'self'` only).

## Retention

| Data | Period | Removed by |
|---|---|---|
| Sent, cancelled and failed messages, with attachments | User's choice: 30, 90, 180 or 365 days, or never. 90 for new accounts; off for accounts that existed before 25 July 2026 until the user picks a period | Daily `retention_sweep` |
| Completed and read cards without a note, whose Mattermost unsave is done | Same choice | Daily `retention_sweep` |
| Drafts, scheduled messages, open cards, cards with a note, and completed cards whose Mattermost unsave failed | Until the user sends, completes or deletes them | Nothing automatic |
| Attachments no message refers to | 7 days | Daily orphan sweep |
| Audit events | 90 days; use of a system utility 180 days | Nightly `audit_purge` |
| Sync logs | 90 days | Nightly `audit_purge` |
| Login sessions | Until idle longer than the session cookie lives | Hourly `session_purge` |

Disconnecting a Mattermost account removes its cards, messages and channel
placements; deleting the Waggle account removes everything of that user,
except audit events. Those run out their own period with `user_id` cleared but
still carry a shortened user id (in the deletion event), the Mattermost
username and the origin marker, so they stay attributable. Attachment files of removed messages go with the orphan sweep, within
7 days. The audit and sync-log periods are environment variables
(`WAGGLE_AUDIT_RETENTION_DAYS`, `WAGGLE_AUDIT_UTILITY_RETENTION_DAYS`,
`WAGGLE_SYNC_LOG_RETENTION_DAYS`); the defaults are above.

Because every user can switch cleanup off, older accounts start with it off,
and drafts and open cards never age out, storage limitation is a user choice,
not a system guarantee. Nothing removes an inactive account, or that of
someone who left: its data stays and its background sync keeps running.
Deleted data also remains in the platform's backups until those expire.

## Points for a DPIA

- **Free text and attachments**: notes, drafts and attachments can hold
  special-category data. Waggle cannot prevent that; encryption at rest limits
  what a leak of the database or a backup alone gives away. Whoever holds
  `WAGGLE_SECRET_KEY`, which sits beside the database in the same environment,
  can read everything.
- **Readable metadata**: the destination of a draft or scheduled message is
  plain, so the database shows who a user writes to, if not what.
- **Acting on the user's behalf**: a scheduled message is posted later through
  the user's own token, without them present.
- **Employees as data subjects**: the audit log records per employee when they
  sign in, export and send attachments. Its purpose is security; using it to
  monitor performance or behaviour falls outside that purpose.
- **Data subject rights**: a user exports their own data in the app (JSON,
  optionally encrypted, without attachments) and deletes their own account
  there. An unencrypted export leaves the managed environment.
- **The document converter**: a production-only component that receives the
  bytes of attachments, which can hold special-category data, and runs
  LibreOffice on untrusted input. Its network egress is narrowed by Gotenberg's
  deny flag, but the platform does not close it (`security.md`). If it were
  compromised it would see every later document until the pod restarts. Cover
  it in the processing register entry and in the processor agreement, next to
  the platform.
- **Status of the product**: see the README. Waggle has not been assessed
  against BIO2, penetration tested, or tested against WCAG, and no DPIA has
  been carried out.

## What the operator fills in

The register entry also needs what only the operator of an instance knows:

- the controller and its contact, and the data protection officer;
- the legal basis;
- where the platform, database and volume run, and whether that is inside the
  EEA;
- the processor agreement with the platform, which also has to cover the
  document converter;
- who has administrative access to the pod, the database and the secret key;
- how long the platform keeps backups, the pod's log and the ingress log
  (which holds raw client addresses);
- whether connections should be limited to the organisation's own Mattermost
  server;
- how accounts of people who left, or of inactive users, are removed;
- who the instance is for, and how users are informed. The in-app terms at
  `/voorwaarden` call Waggle a hobby project and state a 90-day default that
  does not hold for older accounts; an operator will want its own text.
