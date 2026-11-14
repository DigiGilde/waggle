/**
 * Code blocks in the composer: where the caret is with respect to one, and how
 * indentation works inside one, where leading spaces are payload.
 *
 * Everywhere else in a markdown document indentation is either invisible (one
 * to three spaces are dropped by the renderer) or destructive (the fourth makes
 * a code block), which is why Tab keeps moving focus there. Between the fences
 * it is the opposite: the text is shipped to Mattermost verbatim.
 *
 * Not CodeMirror's `indentMore`/`indentLess`. `indentLess` rewrites each line's
 * whole leading whitespace run through `indentString`, so outdenting pasted
 * tab-indented code converts its tabs to spaces - in the one region of the
 * document that is passed through byte for byte. Writing both directions here
 * also puts the width in one visible constant instead of in the `indentUnit`
 * facet's default.
 */
import { syntaxTree } from '@codemirror/language';
import type { ChangeSpec, EditorState, Line, Text, TransactionSpec } from '@codemirror/state';
import type { SyntaxNode } from '@lezer/common';

/**
 * A literal tab is out: nothing sets `tab-size` in Waggle or in Mattermost, so
 * both ends fall back to the CSS initial value of 8 - one Tab, an eight-column
 * jump in the sent message.
 */
const CODE_INDENT = '  ';

/**
 * The nearest enclosing node with one of these names.
 *
 * Both sides, because the caret while typing sits at the end of the document,
 * where `resolveInner(pos, 1)` has no node to its right and lands on Document.
 */
function enclosing(state: EditorState, names: ReadonlySet<string>): SyntaxNode | null {
  const tree = syntaxTree(state);
  const pos = state.selection.main.head;
  for (const side of [1, -1] as const) {
    for (let node: SyntaxNode | null = tree.resolveInner(pos, side); node; node = node.parent) {
      if (names.has(node.name)) return node;
    }
  }
  return null;
}

const FENCE = new Set(['FencedCode']);
const ANY_CODE = new Set(['FencedCode', 'CodeBlock', 'InlineCode']);

/** Four columns: four spaces, or a tab after fewer. */
const CODE_BLOCK_INDENT = /^(?: {4}| {0,3}\t)/;

/**
 * The lines Mattermost renders as an indented code block: four columns of
 * indent at the start of the message, after a blank line or under another such
 * line. Not from the syntax tree: since 0.23 NLDD's parser reads them as text
 * (`text-editor.markdown.js`).
 *
 * An indented paragraph in a list item counts too, although marked renders it
 * as text: there a smiley stays as typed and the spell check skips the line.
 */
export function indentedCodeLines(doc: Text): Line[] {
  const lines: Line[] = [];
  let canStart = true;
  for (let n = 1; n <= doc.lines; n++) {
    const line = doc.line(n);
    const blank = line.text.trim() === '';
    if (canStart && !blank && CODE_BLOCK_INDENT.test(line.text)) lines.push(line);
    else canStart = blank;
  }
  return lines;
}

/**
 * The caret sits in code of any kind: fenced, indented or an inline span.
 * Mattermost shows all three verbatim, so a smiley typed there stays as typed.
 */
export function caretInCode(state: EditorState): boolean {
  const caretLine = state.doc.lineAt(state.selection.main.head).number;
  return (
    enclosing(state, ANY_CODE) !== null ||
    indentedCodeLines(state.doc).some((line) => line.number === caretLine)
  );
}

/**
 * The caret sits on a content line of a fenced block.
 *
 * The delimiter lines are excluded by finding the `CodeMark` children rather
 * than by counting lines, which also covers a fence the user has not closed
 * yet - there the last line is content, not a delimiter. Indenting a delimiter
 * would be the one edit that changes what the block *is*: four spaces in front
 * of ``` stops it being a fence and the backticks become code themselves.
 */
export function onFenceContentLine(state: EditorState): boolean {
  const fence = enclosing(state, FENCE);
  if (!fence) return false;
  const line = state.doc.lineAt(state.selection.main.head).number;
  for (let child = fence.firstChild; child; child = child.nextSibling) {
    if (child.name === 'CodeMark' && state.doc.lineAt(child.from).number === line) return false;
  }
  return true;
}

/**
 * From a ``` line, the code line the caret belongs on; null anywhere else.
 *
 * The code-block button leaves the caret on the opening delimiter, so the first
 * thing typed lands in the fence and stops it being one.
 */
export function fenceContentLine(state: EditorState): Line | null {
  const fence = enclosing(state, FENCE);
  if (!fence) return null;
  const doc = state.doc;
  const here = doc.lineAt(state.selection.main.head).number;

  const delimiters = new Set<number>();
  for (let child = fence.firstChild; child; child = child.nextSibling) {
    if (child.name === 'CodeMark') delimiters.add(doc.lineAt(child.from).number);
  }
  if (!delimiters.has(here)) return null;

  const last = doc.lineAt(Math.max(fence.from, fence.to - 1)).number;
  const step = here === Math.min(...delimiters) ? 1 : -1;
  for (let n = here + step; n >= doc.lineAt(fence.from).number && n <= last; n += step) {
    if (!delimiters.has(n)) return doc.line(n);
  }
  return null;
}

function touchedLines(state: EditorState): number[] {
  const { from, to } = state.selection.main;
  const first = state.doc.lineAt(from).number;
  const last = state.doc.lineAt(to).number;
  const out: number[] = [];
  // A selection that ends exactly on the next line's start has not touched it.
  const end = last > first && state.doc.line(last).from === to ? last - 1 : last;
  for (let n = first; n <= end; n++) out.push(n);
  return out;
}

function specFor(state: EditorState, changes: ChangeSpec[], userEvent: string): TransactionSpec {
  const desc = state.changes(changes);
  // Association 1 so a caret at column 0 ends up after the new indent rather
  // than in front of it.
  return { changes: desc, selection: state.selection.map(desc, 1), userEvent };
}

export function indentCodeChange(state: EditorState): TransactionSpec | null {
  const changes = touchedLines(state).map((n) => ({
    from: state.doc.line(n).from,
    insert: CODE_INDENT,
  }));
  return changes.length ? specFor(state, changes, 'input.indent') : null;
}

/** Removes one tab, or up to `CODE_INDENT.length` spaces, from each touched line. */
export function outdentCodeChange(state: EditorState): TransactionSpec | null {
  const changes: ChangeSpec[] = [];
  for (const n of touchedLines(state)) {
    const line = state.doc.line(n);
    const lead = new RegExp(`^(?:\t| {1,${CODE_INDENT.length}})`).exec(line.text);
    if (lead) changes.push({ from: line.from, to: line.from + lead[0].length });
  }
  return changes.length ? specFor(state, changes, 'delete.dedent') : null;
}
