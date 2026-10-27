/**
 * Link editing for the CodeMirror composer, as markdown text edits: the link
 * *is* the text `[tekst](url)`.
 *
 * The readOnly check sits in the pure half rather than in the view wrappers, so
 * a raw `view.dispatch` cannot slip past it and the guard is testable without a
 * mounted view.
 */
import { syntaxTree } from '@codemirror/language';
import type { EditorState, TransactionSpec } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import type { SyntaxNode } from '@lezer/common';

import { normalizeLinkHref } from '../composerCommands';

export interface LinkAtCaret {
  /** The bracketed text, raw: an escaped `\]` stays escaped. */
  text: string;
  /** Destination, unwrapped from `<>` and unescaped - what the URL field shows. */
  href: string;
  /** Range of the whole `[tekst](url)` construct. */
  from: number;
  to: number;
}

interface LinkGeometry extends LinkAtCaret {
  textFrom: number;
  textTo: number;
  destFrom: number;
  destTo: number;
}

/**
 * The `Link` node the caret sits in, or null.
 *
 * Resolved from both sides so a caret that merely *touches* a link still counts,
 * the same inclusive rule `syntax="hidden"` uses to reveal a construct's markers: the
 * two have to agree, or the bar prefills a URL whose syntax is still hidden.
 */
function enclosingLink(state: EditorState, pos: number): SyntaxNode | null {
  const tree = syntaxTree(state);
  for (const side of [-1, 1] as const) {
    for (let node: SyntaxNode | null = tree.resolveInner(pos, side); node; node = node.parent) {
      if (node.name === 'Link') return node;
    }
  }
  return null;
}

function geometryOf(state: EditorState, link: SyntaxNode): LinkGeometry | null {
  const marks: SyntaxNode[] = [];
  let url: SyntaxNode | null = null;
  // Direct children only: a nested `![alt](img)` carries LinkMarks of its own.
  for (let child = link.firstChild; child; child = child.nextSibling) {
    if (child.name === 'LinkMark') marks.push(child);
    else if (child.name === 'URL' && !url) url = child;
  }
  // `[`, `]`, `(`, `)`. Fewer means a reference link (`[tekst][1]`), which keeps
  // its destination elsewhere in the document - not something to rewrite here.
  if (marks.length < 4) return null;
  const [open, closeText, openParen, closeParen] = marks;
  // No URL child means an empty destination (`[tekst]()`); the parens' interior
  // is then the range to write into. Taking the URL node rather than everything
  // up to `)` also leaves a `"titel"` after the destination alone.
  const destFrom = url ? url.from : openParen.to;
  const destTo = url ? url.to : closeParen.from;
  return {
    text: state.sliceDoc(open.to, closeText.from),
    href: decodeDestination(state.sliceDoc(destFrom, destTo)),
    from: link.from,
    to: link.to,
    textFrom: open.to,
    textTo: closeText.from,
    destFrom,
    destTo,
  };
}

/** The link enclosing the whole selection (a bare caret included), or null. */
function resolveLink(state: EditorState): LinkGeometry | null {
  const sel = state.selection.main;
  const link = enclosingLink(state, sel.from);
  if (!link || sel.to > link.to) return null;
  return geometryOf(state, link);
}

/** The link under the caret, for prefilling the URL field. */
export function linkAt(state: EditorState): LinkAtCaret | null {
  const link = resolveLink(state);
  return link && { text: link.text, href: link.href, from: link.from, to: link.to };
}

function parensBalanced(text: string): boolean {
  let depth = 0;
  for (const ch of text) {
    if (ch === '(') depth += 1;
    else if (ch === ')' && (depth -= 1) < 0) return false;
  }
  return depth === 0;
}

/**
 * A destination as it has to be written.
 *
 * CommonMark ends a bare destination at whitespace or at an unmatched `)`, so
 * those go in angle brackets. Balanced parens survive bare, which keeps the
 * common `..._(programming_language)` shape readable. `<`/`>` are
 * percent-encoded because the bracketed form cannot carry them.
 */
function encodeDestination(href: string): string {
  if (!/[\s<>]/.test(href) && parensBalanced(href)) return href;
  return `<${href.replace(/</g, '%3C').replace(/>/g, '%3E')}>`;
}

/** The inverse, so the field shows the URL and not its markdown spelling. */
function decodeDestination(raw: string): string {
  const inner = /^<([^]*)>$/.exec(raw)?.[1] ?? raw;
  return inner.replace(/\\([^\s\w])/g, '$1');
}

/**
 * The non-whitespace range around the caret, or null when the caret sits in
 * whitespace.
 */
export function wordRangeAt(state: EditorState): { from: number; to: number } | null {
  const pos = state.selection.main.head;
  const line = state.doc.lineAt(pos);
  const text = line.text;
  let start = pos - line.from;
  let end = start;
  while (start > 0 && /\S/.test(text[start - 1])) start--;
  while (end < text.length && /\S/.test(text[end])) end++;
  if (start === end) return null;
  return { from: line.from + start, to: line.from + end };
}

/**
 * The edit that applies `input` as a link, or null when nothing should change.
 *
 * Clearing the field removes the link.
 */
export function applyLinkChange(state: EditorState, input: string): TransactionSpec | null {
  if (state.readOnly) return null;
  const href = normalizeLinkHref(input);
  if (!href) return removeLinkChange(state);
  const dest = encodeDestination(href);
  const sel = state.selection.main;

  // Inside a link, even with text selected: markdown cannot nest links, so
  // wrapping the selection would produce `[a [b](new)](old)`.
  const link = resolveLink(state);
  if (link) {
    // No explicit selection: CodeMirror maps the caret through the change, so it
    // stays where it was in the link text.
    return { changes: { from: link.destFrom, to: link.destTo, insert: dest }, userEvent: 'input' };
  }

  if (!sel.empty) return wrap(state, sel.from, sel.to, dest);
  const word = wordRangeAt(state);
  if (word) return wrap(state, word.from, word.to, dest);

  // Nothing to wrap: empty brackets with the caret between them.
  const insert = `[](${dest})`;
  return {
    changes: { from: sel.from, insert },
    selection: { anchor: sel.from + 1 },
    userEvent: 'input',
  };
}

function wrap(state: EditorState, from: number, to: number, dest: string): TransactionSpec {
  const insert = `[${state.sliceDoc(from, to)}](${dest})`;
  return {
    changes: { from, to, insert },
    selection: { anchor: from + insert.length },
    userEvent: 'input',
  };
}

/** The edit that unwraps the link at the caret to its text, or null if there is none. */
export function removeLinkChange(state: EditorState): TransactionSpec | null {
  if (state.readOnly) return null;
  const link = resolveLink(state);
  if (!link) return null;
  // Two deletions around the text, in document order.
  return {
    changes: [
      { from: link.from, to: link.textFrom },
      { from: link.textTo, to: link.to },
    ],
    userEvent: 'input',
  };
}

/** Apply `input` as a link. False when nothing changed: read-only, or an empty
 *  field with no link to clear. */
export function applyLink(view: EditorView, input: string): boolean {
  return dispatchSpec(view, applyLinkChange(view.state, input));
}

/** Unwrap the link at the caret. False when there is none, or read-only. */
export function removeLink(view: EditorView): boolean {
  return dispatchSpec(view, removeLinkChange(view.state));
}

function dispatchSpec(view: EditorView, spec: TransactionSpec | null): boolean {
  if (!spec) return false;
  view.dispatch(spec);
  view.focus();
  return true;
}
