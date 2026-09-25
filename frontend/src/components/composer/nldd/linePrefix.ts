/**
 * The two line markers NLDD's own commands leave to us (checked against 0.8.92;
 * lists and headings on a single caret are the design system's again):
 *
 * - A quote on an empty line. `toggleQuote` skips a blank line, so on an empty
 *   composer, where that is the only line, the button does nothing.
 * - Taking tasks off, on a caret or across a selection. `toggleTaskList` turns
 *   `- [ ] ` back into `- `, where the task button here is one toggle: the
 *   bullet goes with the box.
 *
 * Everything else returns null and stays with the design system.
 */
import type { EditorState, TransactionSpec } from '@codemirror/state';

const TASK_PREFIX = /^(\s*)([-*+] \[[ xX]\] )/;

/**
 * Strip the task marker from every selected line, but only when every line with
 * text on it is a task; a mixed selection is putting tasks on, which is NLDD's.
 * No explicit selection: CodeMirror maps the caret through the deletions.
 */
function tasksOff(state: EditorState): TransactionSpec | null {
  const { from, to } = state.selection.main;
  const first = state.doc.lineAt(from).number;
  // A selection ending at the start of a line does not include that line.
  const endLine = state.doc.lineAt(to);
  const last = to > from && to === endLine.from ? endLine.number - 1 : endLine.number;

  const changes: { from: number; to: number }[] = [];
  for (let n = first; n <= last; n++) {
    const line = state.doc.line(n);
    if (line.text.trim() === '') continue;
    const match = TASK_PREFIX.exec(line.text);
    if (!match) return null;
    const start = line.from + match[1].length;
    changes.push({ from: start, to: start + match[2].length });
  }
  return changes.length ? { changes, userEvent: 'input.format' } : null;
}

export function linePrefixChange(state: EditorState, key: string): TransactionSpec | null {
  if (key === 'todo') return tasksOff(state);

  const range = state.selection.main;
  if (key !== 'blockquote' || !range.empty) return null;
  const line = state.doc.lineAt(range.head);
  if (line.text.trim() !== '') return null;
  return {
    changes: { from: line.from, to: line.to, insert: `${line.text}> ` },
    selection: { anchor: line.to + 2 },
    userEvent: 'input.format',
  };
}
