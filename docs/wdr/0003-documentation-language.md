# WDR-0003: Documentation in English, interface in Dutch

- **Status**: Accepted
- **Date**: 2026-08-07

## Context

Waggle started as Dutch throughout. The convention was code-facing versus
human-facing: commit messages, branch names and code comments in English;
`README.md`, `docs/**` and `CHANGELOG.md` in Dutch, because those were read by
users and operators rather than contributors.

That split holds only while the contributors are Dutch. A survey of what would
be needed to make the app multilingual found that the actual government coupling
is small - no DigiD, eHerkenning, PKIoverheid, Digikoppeling or BSN anywhere, a
domain that is purely Mattermost, and generic OIDC - but that a reader who does
not speak Dutch cannot get as far as the code, because every document explaining
how to run, deploy and secure the thing is Dutch.

Translating the interface is a much larger job (roughly 215 strings, hand-written
relative-time and pluralisation logic, ~270 test assertions bound to visible
text, and a design system whose own accessibility labels are Dutch with no global
locale switch). The documentation is separable from it, and is what blocks a
contributor first.

## Decision

Everything written *about* the code is English: `README.md`, `CHANGELOG.md`,
`docs/**`, `CONTRIBUTING.md`, `SECURITY.md`, `CODE_OF_CONDUCT.md`, plus the
existing English commit messages, comments and Claude instructions.

The product surface stays Dutch: all UI strings, and the route paths that mirror
them (`/leeslijst`, `/instellingen`). Where English prose quotes a UI string
("Doe nu", "Wacht op verzending") it stays Dutch, because that is the literal
text in the code.

A backend `detail` that the frontend renders verbatim counts as UI text and is
therefore Dutch. Routers whose errors are never displayed keep English details.

## Consequences

- `publiccode.yml` carries an English description alongside the Dutch one.
  `localisation.availableLanguages` stays `[nl]`: that describes the software,
  which is still Dutch-only.
- The CHANGELOG mixes languages by design - English prose quoting Dutch labels.
  Its opening line says so, otherwise it reads as a sloppy translation.
- The error-message rule is a per-string judgement with no gate behind it. A new
  endpoint whose errors get displayed later will be English until someone
  notices. The structural fix is error codes on the API with the text in the
  frontend, which this decision does not make.
- Dutch-speaking operators now read English deployment instructions. Accepted:
  the operator is also the maintainer here.

## Revisit when

The interface itself gets translated. At that point the Dutch backend `detail`
strings become a liability rather than a feature, and the error-code refactor
this record defers should happen first.
