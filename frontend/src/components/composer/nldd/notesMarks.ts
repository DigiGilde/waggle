/**
 * Underline and highlight for the notes editor: `<u>…</u>` and `<mark>…</mark>`.
 *
 * Markdown has no syntax for either, so they live in the document as raw HTML;
 * `renderSafeMarkdown()` passes both (`u` and `mark` are in DOMPurify's
 * ALLOWED_TAGS).
 *
 * `markdown({ extensions: GFM })` gives inline HTML **one `HTMLTag` leaf per
 * tag**; nothing in the tree spans the pair, so opening and closing tags are
 * matched here with a stack and the range between them is what gets styled.
 *
 * A tag alone on its own line parses instead as an opaque `HTMLBlock` with no
 * `HTMLTag` children, so such a pair stays plain source.
 *
 * NLDD's own `toggleInlineWrap` is not reusable: the package exports map
 * exposes no path to `text-editor.commands.js`, and it takes one symmetric
 * marker found via an enclosing syntax node - `<u>`/`</u>` is asymmetric with
 * no node around it.
 */
import { syntaxTree } from '@codemirror/language';
import { type EditorState, EditorSelection, type Extension } from '@codemirror/state';
import {
  type Command,
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
} from '@codemirror/view';

import { isEditing } from './caretReveal';

export type NotesMarkName = 'u' | 'mark';

/** A matched tag pair. The styled content is `open.to` .. `close.from`. */
export interface NotesMark {
  name: NotesMarkName;
  open: { from: number; to: number };
  close: { from: number; to: number };
}

const TAGS: Record<NotesMarkName, { open: string; close: string }> = {
  u: { open: '<u>', close: '</u>' },
  mark: { open: '<mark>', close: '</mark>' },
};

/** `<u>`, `</mark>`, `<mark class="x">`; group 3 catches a self-closing `<u/>`. */
const TAG_RE = /^<(\/?)(u|mark)\b[^>]*?(\/?)>$/i;

interface Tag {
  name: NotesMarkName;
  closing: boolean;
  from: number;
  to: number;
}

function parseTag(state: EditorState, from: number, to: number): Tag | null {
  const m = TAG_RE.exec(state.sliceDoc(from, to));
  if (!m || m[3]) return null; // `<u/>` encloses nothing
  return { name: m[2].toLowerCase() as NotesMarkName, closing: m[1] === '/', from, to };
}

/**
 * Matched `<u>`/`<mark>` pairs, ascending by opening tag. Pure in the state, so
 * it is testable without a mounted view.
 */
export function findNotesMarks(
  state: EditorState,
  visibleRanges: readonly { from: number; to: number }[],
): NotesMark[] {
  const open: Tag[] = [];
  const out: NotesMark[] = [];
  const tree = syntaxTree(state);
  for (const { from, to } of visibleRanges) {
    tree.iterate({
      from,
      to,
      enter: (node) => {
        if (node.name !== 'HTMLTag') return;
        const tag = parseTag(state, node.from, node.to);
        if (!tag) return;
        if (!tag.closing) {
          open.push(tag);
          return;
        }
        // Innermost *same-name* opener, so crossed tags (`<u>a <mark>b</u> c</mark>`)
        // still yield two pairs instead of dropping both on the floor.
        for (let i = open.length - 1; i >= 0; i--) {
          if (open[i].name !== tag.name) continue;
          const start = open.splice(i, 1)[0];
          out.push({
            name: tag.name,
            open: { from: start.from, to: start.to },
            close: { from: tag.from, to: tag.to },
          });
          break;
        }
      },
    });
  }
  return out.sort((a, b) => a.open.from - b.open.from);
}

/** Notes are short, so a pair opening above the viewport is worth the full scan. */
function allNotesMarks(state: EditorState): NotesMark[] {
  return findNotesMarks(state, [{ from: 0, to: state.doc.length }]);
}

const contentDeco: Record<NotesMarkName, Decoration> = {
  u: Decoration.mark({ class: 'cm-wg-u' }),
  mark: Decoration.mark({ class: 'cm-wg-mark' }),
};
const hiddenTag = Decoration.replace({});

export interface NotesMarkRange {
  from: number;
  to: number;
  deco: Decoration;
}

/**
 * The content to style plus the tags to hide, unsorted. Tags stay visible on
 * the pair the caret is in, the way `syntax="hidden"` reveals the source of the
 * inline construct being edited. `active` is false when nobody is typing here:
 * the selection stays behind after a blur, but it reveals nothing.
 */
export function notesMarkRanges(
  state: EditorState,
  visibleRanges: readonly { from: number; to: number }[],
  active: boolean,
): NotesMarkRange[] {
  const sel = state.selection.main;
  const out: NotesMarkRange[] = [];
  for (const pair of findNotesMarks(state, visibleRanges)) {
    // `<u></u>`: a mark decoration may not be empty, and hiding both tags of an
    // empty pair would erase it from the screen entirely.
    if (pair.close.from === pair.open.to) continue;
    out.push({ from: pair.open.to, to: pair.close.from, deco: contentDeco[pair.name] });
    if (active && isEditing(sel, pair.open.from, pair.close.to)) continue;
    out.push({ from: pair.open.from, to: pair.open.to, deco: hiddenTag });
    out.push({ from: pair.close.from, to: pair.close.to, deco: hiddenTag });
  }
  return out;
}

function build(view: EditorView, focused: boolean): DecorationSet {
  const ranges = notesMarkRanges(view.state, view.visibleRanges, focused && !view.state.readOnly);
  // Sorted by Decoration.set rather than a RangeSetBuilder: crossed and nested
  // pairs produce overlapping mark ranges, which a builder cannot take.
  return Decoration.set(ranges.map(({ from, to, deco }) => deco.range(from, to)), true);
}

/**
 * Focus in the text, or on something inside it such as a link's open badge.
 * NLDD keeps the same answer in a state field its exports map does not expose.
 */
function holdsFocus(view: EditorView): boolean {
  if (view.hasFocus) return true;
  const active = view.root.activeElement;
  return active !== null && active !== view.contentDOM && view.contentDOM.contains(active);
}

const notesMarkPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    private view: EditorView;
    private focused: boolean;
    private destroyed = false;
    constructor(view: EditorView) {
      this.view = view;
      this.focused = holdsFocus(view);
      this.decorations = build(view, this.focused);
    }
    update(update: ViewUpdate) {
      if (
        update.docChanged ||
        update.viewportChanged ||
        update.selectionSet ||
        update.startState.readOnly !== update.state.readOnly
      ) {
        this.decorations = build(update.view, this.focused);
      }
      // Checked again a microtask later: a toolbar command dispatches while its
      // button has focus and only then focuses the text, and no update follows.
      if (holdsFocus(update.view) !== this.focused) queueMicrotask(() => this.syncFocus());
    }
    private syncFocus() {
      if (this.destroyed) return;
      const focused = holdsFocus(this.view);
      if (focused === this.focused) return;
      this.focused = focused;
      this.decorations = build(this.view, focused);
      this.view.dispatch({});
    }
    destroy() {
      this.destroyed = true;
    }
  },
  { decorations: (v) => v.decorations },
);

const notesMarksTheme = EditorView.theme({
  '.cm-wg-u': { textDecoration: 'underline' },
  '.cm-wg-mark': {
    backgroundColor: 'var(--semantics-content-mark-background-color)',
    color: 'var(--semantics-content-mark-color)',
    borderRadius: 'var(--semantics-controls-xs-corner-radius)',
    // Block padding only. A padded mark has no coordsAt hook, so inline padding
    // makes the caret jump at the edge depending on which side it arrives from;
    // NLDD's inline-code chip skips it for the same reason.
    paddingBlock: 'var(--primitives-space-1)',
  },
});

export const notesMarks: Extension = [notesMarkPlugin, notesMarksTheme];

/** The innermost pair of `name` whose content encloses `range` on both sides. */
function enclosing(
  pairs: readonly NotesMark[],
  name: NotesMarkName,
  range: { from: number; to: number },
): NotesMark | undefined {
  let best: NotesMark | undefined;
  for (const pair of pairs) {
    if (pair.name !== name) continue;
    if (pair.open.to > range.from || pair.close.from < range.to) continue;
    if (!best || pair.open.from > best.open.from) best = pair;
  }
  return best;
}

/**
 * Wrap the selection in `name`, or strip the pair already around it.
 *
 * Returns false without touching the document on a read-only view: a raw
 * dispatch bypasses that facet, so the command has to check it itself.
 */
export function toggleNotesMark(view: EditorView, name: NotesMarkName): boolean {
  if (view.state.readOnly) return false;
  const pairs = allNotesMarks(view.state);
  view.dispatch({
    ...view.state.changeByRange((range) => {
      const wrap = enclosing(pairs, name, range);
      if (!wrap) {
        const { open, close } = TAGS[name];
        return {
          changes: [
            { from: range.from, insert: open },
            { from: range.to, insert: close },
          ],
          range: EditorSelection.range(range.from + open.length, range.to + open.length),
        };
      }
      // Two cursors in the same pair both delete the same tags; changeByRange
      // maps the second range's changes through the first's, so it collapses to
      // a no-op rather than deleting twice.
      const openLen = wrap.open.to - wrap.open.from;
      return {
        changes: [
          { from: wrap.open.from, to: wrap.open.to },
          { from: wrap.close.from, to: wrap.close.to },
        ],
        range: EditorSelection.range(range.from - openLen, range.to - openLen),
      };
    }),
    userEvent: 'input',
  });
  view.focus();
  return true;
}

/** Whether the selection sits inside a pair of `name`, enclosed on both sides. */
export function isNotesMarkActive(state: EditorState, name: NotesMarkName): boolean {
  return enclosing(allNotesMarks(state), name, state.selection.main) !== undefined;
}

export const toggleUnderline: Command = (view) => toggleNotesMark(view, 'u');
export const toggleHighlight: Command = (view) => toggleNotesMark(view, 'mark');
export const isUnderlineActive = (state: EditorState): boolean => isNotesMarkActive(state, 'u');
export const isHighlightActive = (state: EditorState): boolean => isNotesMarkActive(state, 'mark');
