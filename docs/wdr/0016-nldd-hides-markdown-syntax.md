# WDR-0016: The composer hides markdown syntax with NLDD's `syntax="hidden"`

- **Status**: Accepted
- **Date**: 2026-10-27
- **Supersedes**: the marker-hiding and quote-bar parts of [WDR-0006](0006-nldd-text-editor-engine.md)

## Context

WDR-0006 made marker hiding and the quote bar Waggle's own: a decoration
layer over NLDD's syntax tree (`hideMarkers.ts`) and a bar in the margin of a
quote line (`quoteBar.ts`), together nearly 600 lines plus their tests.

NLDD 0.13 ships `syntax="hidden"` on `nldd-text-editor`. It hides the markers
of every construct the caret is not in, draws task checkboxes, list numbers,
a quote line and a code block head with its language, and adds syntax
highlighting and a "Kopieer" button to code blocks.

## Decision

The composer sets `syntax="hidden"` (`NlddMarkdownEditor.vue`) and Waggle's
own hiding and quote bar are gone (#512). A sent message draws its quote with
NLDD's border token, so it matches the composer (#514).

What the subclass still adds: kaomoji expansion, the file-drop guard, the
notes-only `<u>`/`<mark>` marks (which hide their own tags, since NLDD does
not know them), spell-check ranges for Mattermost syntax, the Tab/Mod-]
indent keymap, the typeahead bridges of WDR-0015, the two line-prefix cases
NLDD leaves, the caret after a new code block, and the link commands. Insert
at the caret has been NLDD's own since 0.8.87.

## Consequences

- What is hidden, and how, follows NLDD's release, not ours. The e2e specs
  assert NLDD's class names (`cm-md-quote-line`, `cm-md-code-language`), so a
  rename fails there, not in typecheck.
- `notesMarks.ts` and `linkCommands.ts` must keep NLDD's inclusive reveal
  rule (a construct shows its source while the caret touches it), or the link
  bar prefills a link whose syntax is still hidden.
- Accepted gaps, reported to NLDD rather than patched here:
  - with the caret in a code block, its closing fence shows as a line of its
    own;
  - with the caret anywhere in a quote, every `>` shows and the quote line
    goes;
  - a nested quote draws one line, where a sent message draws one per level.

## Revisit when

- NLDD hides custom inline HTML such as `<u>`/`<mark>`: the tag hiding in
  `notesMarks.ts` can go.
- A gap above turns out to hinder users and NLDD will not change it. Going
  back to a layer of our own needs a new record.
