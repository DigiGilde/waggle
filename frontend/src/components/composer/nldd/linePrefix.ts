/**
 * The markers that live at the start of a line: list, task, quote, heading.
 *
 * NLDD's own commands write them for a selection spanning lines, and two things
 * follow from that which a toolbar button on a single caret needs differently:
 *
 * - A blank line is skipped on purpose (`mapSelectedLines` returns it
 *   untouched), so a multi-line selection does not get `- ` on its empty lines.
 *   On an empty composer that is the only line, so the button does nothing; and
 *   on a line holding just `- `, switching to a numbered list strips the marker
 *   and then declines to add one, leaving the line empty.
 * - Nothing moves the caret, so a marker written in front of it leaves it
 *   before the text it just created.
 *
 * So this owns exactly the cases where those bite: a collapsed caret on a line
 * with no text of its own, plus the task toggle, whose "off" has to take the
 * bullet with it - the button is one toggle, not two. Everything else returns
 * null and stays with the design system, including bullet <-> ordered on a line
 * with text and the numbering across a selection.
 */
import type { EditorState, TransactionSpec } from '@codemirror/state';

/** A task marker is matched before a plain bullet: `- [ ] ` starts with `- `. */
const LIST_PREFIX = /^(\s*)((?:[-*+] \[[ xX]\] |[-*+] |\d+[.)] ))/;
const QUOTE_PREFIX = /^(\s*)(> ?)/;
const HEADING_PREFIX = /^(\s*)(#{1,6} )/;

const LIST_MARKER: Record<string, string> = {
  bulletList: '- ',
  orderedList: '1. ',
  todo: '- [ ] ',
};

function headingMarker(key: string): string | null {
  const level = /^heading([1-6])$/.exec(key)?.[1];
  return level ? '#'.repeat(Number(level)) + ' ' : null;
}

/** The family a key belongs to, so a quote does not strip a list. */
function patternFor(key: string): RegExp {
  if (key === 'blockquote') return QUOTE_PREFIX;
  return headingMarker(key) ? HEADING_PREFIX : LIST_PREFIX;
}

function markerFor(key: string): string | null {
  if (key === 'blockquote') return '> ';
  return headingMarker(key) ?? LIST_MARKER[key] ?? null;
}

export function linePrefixChange(state: EditorState, key: string): TransactionSpec | null {
  const want = markerFor(key);
  const range = state.selection.main;
  if (!want || !range.empty) return null;

  const line = state.doc.lineAt(range.head);
  const match = patternFor(key).exec(line.text);
  const indent = match?.[1] ?? /^\s*/.exec(line.text)?.[0] ?? '';
  const current = match?.[2] ?? '';
  const content = line.text.slice(indent.length + current.length);

  // With text on the line only the task toggle needs us; the rest is correct
  // already and knows more than this does about a multi-item list.
  if (content.trim() !== '' && key !== 'todo') return null;

  // The buttons are toggles; the heading menu is a picker, where choosing the
  // level you already have must not drop you back to a paragraph.
  const toggles = headingMarker(key) === null;
  const next = toggles && current === want ? '' : want;
  const caretInContent = Math.max(0, range.head - line.from - indent.length - current.length);
  return {
    changes: { from: line.from, to: line.to, insert: indent + next + content },
    selection: { anchor: line.from + indent.length + next.length + Math.min(caretInContent, content.length) },
    userEvent: 'input.format',
  };
}
