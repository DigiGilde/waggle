# WDR-0015: The composer's typeaheads run in nldd-text-editor

- **Status**: Accepted
- **Date**: 2026-10-25
- **Supersedes**: the typeahead paragraph of [WDR-0006](0006-nldd-text-editor-engine.md)

## Context

WDR-0006 kept Waggle's own @-mention, ~channel and :shortcode lists next to
the editor, because the element's typeahead inserted `[@Label](user:id)`, knew
only `@`, and drew text-only rows. Up to 0.8.92 its query also stopped at a
space, an accented letter and a `+`, and an empty list closed without a word.

NLDD 0.8.93 to 0.8.94 closed all of that: a list per trigger with its own
`source`, `query`, `emptyText` and `insert`, rows with an avatar, icon or
symbol, and accents and `+` in the default query. Waggle's lists were a second
popup with its own keyboard handling and a live region standing in for
combobox semantics, which it could not have across the shadow boundary.

## Decision

The three lists are `typeaheads` on `<waggle-text-editor>`
(`composerTypeaheads.ts`). Waggle supplies the candidates, the empty-state
text and what a pick writes (`@username `, `~slug ` or a URL, the emoji);
the element owns the popup, the keys and the accessibility. What the element
does not do yet is bridged in the subclass, and each bridge is meant to go
once NLDD covers it: Tab picks like Enter, Escape leaves an open list to the
element, the listbox gets a Dutch name through CodeMirror's `Completions`
phrase, the list stays within a phone's width, and a live region announces
the number of rows and the empty-state message.

## Consequences

- One popup implementation, the design system's: `aria-activedescendant`
  on the editor, the list in the top layer, NLDD's menu styling in both themes.
- The listbox has one name ("Suggesties") for all three lists; Waggle's named
  each kind.
- The element prefixes the trigger to a row's text, so a person's row leads
  with `@username`, what a pick inserts, and has the display name under it.
  A channel row still reads `~` + the display name: the API carries no slug
  of its own, by design.
- Escape is checked against `typeaheadOpen()` before it releases focus to the
  toolbar, and Tab against the completion state before it indents. Both read
  CodeMirror state or NLDD class names directly, so an NLDD release can break
  them without a type error.

## Revisit when

- NLDD lets a list name its own listbox, or label a row without the trigger.
- The element's popup loses something a composer needs (a reason to go back
  to our own list would need a new record).
