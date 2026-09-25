import { markdown } from '@codemirror/lang-markdown';
import { EditorState } from '@codemirror/state';
import { GFM } from '@lezer/markdown';
import { describe, expect, it } from 'vitest';

import { linePrefixChange } from './linePrefix';

/** `|` marks the caret. */
function stateFor(marked: string): EditorState {
  const at = marked.indexOf('|');
  const doc = marked.replace('|', '');
  return EditorState.create({
    doc,
    selection: { anchor: at < 0 ? doc.length : at },
    extensions: [markdown({ extensions: GFM })],
  });
}

/** The document after applying, with `|` back in at the caret, or null. */
function applied(marked: string, key: string): string | null {
  const state = stateFor(marked);
  const spec = linePrefixChange(state, key);
  if (!spec) return null;
  const tr = state.update(spec);
  const pos = tr.state.selection.main.head;
  const doc = tr.state.doc.toString();
  return doc.slice(0, pos) + '|' + doc.slice(pos);
}

describe('a quote on an empty line', () => {
  // NLDD's toggleQuote skips a blank line, which on an empty composer is the
  // only line there is.
  it('writes the marker and puts the caret behind it', () => {
    expect(applied('|', 'blockquote')).toBe('> |');
    expect(applied('  |', 'blockquote')).toBe('  > |');
  });

  it('leaves a line with text, and taking a quote off, to the design system', () => {
    expect(applied('ci|taat', 'blockquote')).toBeNull();
    expect(applied('> |', 'blockquote')).toBeNull();
  });
});

describe('taking a task off', () => {
  // NLDD's toggleTaskList leaves `- ` behind; the button is one toggle, so the
  // bullet goes with the box.
  it('removes the checkbox and the bullet', () => {
    expect(applied('- [ ] ta|ak', 'todo')).toBe('ta|ak');
    expect(applied('- [x] taak|', 'todo')).toBe('taak|');
    expect(applied('- [ ] |', 'todo')).toBe('|');
  });

  it('keeps the indentation', () => {
    expect(applied('  - [ ] ta|ak', 'todo')).toBe('  ta|ak');
  });

  it('leaves putting a task on to the design system', () => {
    expect(applied('ta|ak', 'todo')).toBeNull();
    expect(applied('- ta|ak', 'todo')).toBeNull();
    expect(applied('|', 'todo')).toBeNull();
  });
});

describe('taking tasks off across a selection', () => {
  /** Selects from `anchor` to `head` and returns the document after 'todo', or null. */
  function tasksOff(doc: string, anchor: number, head: number): string | null {
    const state = EditorState.create({
      doc,
      selection: { anchor, head },
      extensions: [markdown({ extensions: GFM })],
    });
    const spec = linePrefixChange(state, 'todo');
    return spec ? state.update(spec).state.doc.toString() : null;
  }

  it('removes the checkbox and the bullet from every line, as on a single line', () => {
    const doc = '- [ ] een\n- [x] twee';
    expect(tasksOff(doc, 0, doc.length)).toBe('een\ntwee');
  });

  it('skips blank lines and keeps each line\'s indentation', () => {
    const doc = '- [ ] een\n\n  - [ ] twee';
    expect(tasksOff(doc, 0, doc.length)).toBe('een\n\n  twee');
  });

  it('leaves a mixed selection to the design system, which puts tasks on', () => {
    const doc = '- [ ] een\ntwee';
    expect(tasksOff(doc, 0, doc.length)).toBeNull();
  });

  it('does not count the line a selection ends at the very start of', () => {
    const doc = '- [ ] een\ntwee';
    expect(tasksOff(doc, 0, 10)).toBe('een\ntwee');
  });
});

describe('everything else', () => {
  it.each(['bulletList', 'orderedList', 'heading2'])('leaves %s to the design system', (key) => {
    expect(applied('|', key)).toBeNull();
    expect(applied('- |', key)).toBeNull();
  });
});
