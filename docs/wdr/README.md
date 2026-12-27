# Waggle Decision Records (WDR)

A WDR records a decision that is expensive to reverse and cheap to forget: why
Waggle deviates from a standard, why a platform option was chosen over the
obvious one, why a rule exists that looks arbitrary from the code alone.

It is not a design document and not a changelog entry. If the answer to "why is
this like this?" is visible in the code or in `git log`, it does not need a WDR.

## Format

Copy the shape of an existing record. Five headings, kept short:

- **Context** - the situation and the constraint. What made a choice necessary.
- **Decision** - what we do, in one or two sentences.
- **Consequences** - what this costs us, including what it makes harder.
- **Revisit when** - the concrete trigger that should reopen this. A WDR without
  one quietly becomes permanent.

Front matter carries `Status` (Proposed / Accepted / Superseded by WDR-NNNN) and
`Date`. A superseded record is never deleted or edited into something else: add
a new one and link them. The record of a decision we reversed is worth more than
the decision itself.

Number files `NNNN-short-slug.md`, sequentially, never reused.

## Index

| # | Title | Status | Date |
|---|---|---|---|
| [0001](0001-oauth-client-authentication.md) | `client_secret_basic` instead of `private_key_jwt` | Accepted | 2026-05-11 |
| [0002](0002-path-based-ingress.md) | Path-based ingress instead of a frontend proxy | Accepted | 2026-05-11 |
| [0003](0003-documentation-language.md) | Documentation in English, interface in Dutch | Accepted | 2026-08-07 |
| [0004](0004-generated-api-types.md) | Generated API types, and what still isn't typed | Accepted | 2026-08-09 |
| [0005](0005-nldd-a-la-carte-imports.md) | NLDD imported per component, not through the barrel | Superseded by 0017 | 2026-08-09 |
| [0006](0006-nldd-text-editor-engine.md) | The composer edits markdown source, on nldd-text-editor | Accepted; typeaheads superseded by 0015, marker hiding by 0016 | 2026-08-10 |
| [0007](0007-card-bound-outgoing-post-route.md) | A card-bound outgoing post derives its route from its card | Accepted | 2026-08-16 |
| [0008](0008-rijkssans-is-not-ours-to-ship.md) | Waggle does not ship RijksSans | Accepted | 2026-08-18 |
| [0009](0009-session-revalidation-not-a-ceiling.md) | A session is re-checked at Keycloak, not capped by a clock | Accepted | 2026-09-20 |
| [0010](0010-client-address-is-not-evidence.md) | The client address is an indication, not evidence | Superseded by 0013 | 2026-09-20 |
| [0011](0011-card-less-reply-stores-its-thread-root.md) | A card-less reply stores its own thread root | Accepted | 2026-08-18 |
| [0012](0012-message-prose-css-not-nldd-rich-text.md) | Mattermost messages use Waggle's prose CSS, not nldd-rich-text | Accepted | 2026-09-23 |
| [0013](0013-client-address-keys-the-audit-throttle.md) | The client address keys the login-failure audit throttle again | Accepted | 2026-09-25 |
| [0014](0014-vue-for-the-application-nldd-for-the-components.md) | Vue for the application, NLDD for the components | Accepted | 2026-09-25 |
| [0015](0015-composer-typeaheads-are-nldds.md) | The composer's typeaheads run in nldd-text-editor | Accepted | 2026-10-25 |
| [0016](0016-nldd-hides-markdown-syntax.md) | The composer hides markdown syntax with NLDD's `syntax="hidden"` | Accepted | 2026-10-27 |
| [0017](0017-nldd-imports-stay-per-component.md) | NLDD stays imported per component, for size alone | Accepted | 2026-11-14 |
| [0018](0018-office-previews-through-a-converter-component.md) | Office previews through a converter component, not in the browser | Accepted | 2026-10-30 |

## Candidates not yet written

Decisions that live only in commit messages or in `.claude/CLAUDE.md` today, and
would earn a record if someone reconstructs the reasoning:

- Postgres only; the SQLite option dropped.
- OIDC only; no local password authentication.
- No type scale of its own - sizes come from NLDD (#181).
- `nldd-app-view` not adopted.
