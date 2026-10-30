# WDR-0006: The composer edits markdown source, on nldd-text-editor

- **Status**: Accepted; the typeahead part superseded by [WDR-0015](0015-composer-typeaheads-are-nldds.md), marker hiding and the quote bar by [WDR-0016](0016-nldd-hides-markdown-syntax.md)
- **Date**: 2026-08-10

## Context

Every composer in Waggle (the reply box, the new-message window and card notes)
ran on Tiptap. Tiptap is a WYSIWYG editor over ProseMirror: the document is a
node tree, `**vet**` is a mark on a range, and the markdown a user typed is
reconstructed on the way out by `tiptap-markdown`.

That reconstruction is where the bugs were. Everything Waggle sends goes to
Mattermost as markdown text, and the serialiser kept changing it: `~town-square`
came out `\~town-square` (so Mattermost stopped autolinking the channel), task
lists gained a blank line between items, hard breaks needed a custom node to
survive. Each was fixable, and each fix was a patch on a round-trip that has no
reason to be lossless - a node tree and a markdown string are not the same
shape.

The design system has since shipped `nldd-text-editor` (beta): a CodeMirror 6
editor whose document *is* the markdown. It also owns the Rijkshuisstijl
typography, focus ring and toolbar semantics we were reproducing by hand.

Its trade-off is that markdown syntax stays on screen. We hide it: the markers
of the construct the caret is in are shown, everything else is replaced with a
zero-width decoration. Type `**vet**`, move on, and the line reads as **vet**.

## Decision

All three composers run on `nldd-text-editor`. Waggle subclasses it as
`<waggle-text-editor>` rather than wrapping it, using the `view` and
`buildExtensions()` seam the component documents as protected, and adds what a
Mattermost composer needs that the element does not expose: insert at the caret,
a caret anchor for our own typeaheads, marker hiding, the Tab/Mod-] indent
keymap, the quote bar, kaomoji expansion, the file-drop guard, and the
notes-only `<u>`/`<mark>` marks.

The element's own `@`-typeahead is not used. It inserts `[@Label](user:id)`,
where Mattermost needs a bare `@username`; it triggers on `@` only, so there is
no `:shortcode`; and its rows are text-only, so no avatars.

## Consequences

- No serialiser between what is typed and what is sent. The regressions above
  cannot recur, because nothing rewrites the text.
- Tiptap, ProseMirror and `tiptap-markdown` leave the dependency tree, but this
  is not a bundle win: CodeMirror and `@lezer/markdown` are 27 kB gzip larger
  than what they replace. The 39% the app actually dropped is WDR-0005's.
- One editor for all three composers, through `MessageEditor.vue`. Notes used to
  be a second implementation and drifted; two props (`notesMarks`, `onAttach`)
  now carry the difference.
- We depend on a component the design system marks **beta**, and on two of its
  members being protected rather than private. A release that renames either
  breaks the subclass at build time, not silently.
- Marker hiding is ours, not NLDD's. It is a decoration layer over their syntax
  tree, so a change in how they configure `@lezer/markdown` can shift what it
  hides. `hideMarkers.test.ts` asserts the visible text for each construct.
- Anything that reached into the old DOM had to move: CSS rules on
  `.ProseMirror`, e2e assertions on `<h2>`/`<a>`, and the editor is now inside a
  shadow root.

## Revisit when

- NLDD gives the element an insert-at-caret API, a configurable typeahead
  trigger, or marker hiding of its own - then most of the subclass can go.
- The element leaves beta with a breaking change to `view` / `buildExtensions()`.
- Users ask for a WYSIWYG surface that markdown source cannot give them (tables
  by drag, inline images).
