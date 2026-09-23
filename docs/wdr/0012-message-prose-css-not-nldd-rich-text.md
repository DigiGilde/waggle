# WDR-0012: Mattermost messages use Waggle's prose CSS, not nldd-rich-text

- **Status**: Accepted
- **Date**: 2026-09-23

## Context

Every Mattermost message Waggle shows is markdown, rendered to sanitized HTML
by `renderSafeMarkdown()` and put in the DOM with `v-html`. NLDD's intended
home for HTML like that is `nldd-rich-text`: it styles raw `<a>`, lists,
quotes, code and headings without a shadow root, and it is what the NLDD skill
recommends for markdown output.

Waggle shows that HTML in two very different shapes:

- **Full messages** - the card-detail modal, the channel window, an expanded
  row, a text-attachment preview. Running text, read as text.
- **Clamped previews** - a card row, an outbox row. Two or three lines that
  must show as much of the message as possible.

We evaluated `nldd-rich-text` for the full messages at NLDD 0.8.70
([NederlandseDigitaleDienst/design-system#158](https://github.com/NederlandseDigitaleDienst/design-system/issues/158),
then still `MinBZK/storybook`).
Two of the objections from then are fixed upstream: the reading measure
already follows a narrow container (it is a `minmax(0, ...)` ceiling), and a
`pre` from a markdown renderer now gets block styling and scrolls
horizontally. One objection remains, measured at 0.8.90: headings use the
**display scale**. `nldd-rich-text h1` is `--primitives-font-display-1-*`,
36-52px depending on container width, set directly in `rich-text.css` with no
component token in between. A `#` in a chat message is not a page title, and
nothing short of overriding NLDD's own selectors changes that.

The clamped previews are a separate problem. `nldd-rich-text` is a
`display: grid` with main, wide and full zones, and places every paragraph,
list and quote as its own block. A preview needs the opposite: every block
flattened to one inline run with a separator, and long links cut on one line,
so a two-line clamp shows content instead of structure. NLDD has no line
clamp and no link truncation anywhere in the package.

## Decision

Render Mattermost messages with Waggle's own stylesheet,
`src/styles/rendered-markdown.css`, on every surface:

- `.wg-prose` for full messages, with a message-sized heading scale in `em`
  and NLDD's own values where they apply (inline code at `0.85em`).
- `.wg-prose-clamped` and `.wg-prose-inline` for previews, which flatten
  blocks and cut long links so a CSS line clamp shows content.

The stylesheet is one shared, global file rather than a copy per component.

## Consequences

- Waggle maintains prose styling NLDD already maintains, and fixes that land
  in NLDD's `rich-text.css` do not reach Waggle on a bump. Someone has to read
  the NLDD changelog for `rich-text` changes and port what applies.
- The two can drift visually: a message in Waggle and a rich-text page in
  another NLDD app need not look alike.
- The clamped-preview classes would stay Waggle's own even if the decision
  below is reversed; only the full-message surfaces would move.

## Revisit when

`nldd-rich-text` offers a compact heading scale (an attribute or a component
token for the heading font), or NLDD itself stops using the display scale
there. Then move the full-message surfaces (`CardDetailsModal`,
`MessageItem`, the expanded `CardRow`, `TextPreviewModal`) onto
`nldd-rich-text` and delete the `.wg-prose` rules it covers. The heading
scale has not been raised upstream yet; that issue is the first step.
