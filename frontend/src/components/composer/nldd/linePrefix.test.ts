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

describe('an empty line', () => {
  it.each([
    ['bulletList', '- |'],
    ['orderedList', '1. |'],
    ['todo', '- [ ] |'],
    ['blockquote', '> |'],
    ['heading2', '## |'],
  ])('%s writes its marker and puts the caret behind it', (key, expected) => {
    expect(applied('|', key)).toBe(expected);
  });
});

describe('a line that is only a marker', () => {
  // The route the user takes: make a list with the button, then change your
  // mind. NLDD strips the old marker and then declines to add the new one,
  // because the stripped line is blank - so the line ends up empty.
  it('switches between list types instead of emptying the line', () => {
    expect(applied('- |', 'orderedList')).toBe('1. |');
    expect(applied('1. |', 'bulletList')).toBe('- |');
    expect(applied('- |', 'todo')).toBe('- [ ] |');
    expect(applied('- [ ] |', 'bulletList')).toBe('- |');
  });

  it('removes the marker when the same button is pressed again', () => {
    expect(applied('- |', 'bulletList')).toBe('|');
    expect(applied('1. |', 'orderedList')).toBe('|');
    expect(applied('- [ ] |', 'todo')).toBe('|');
    expect(applied('> |', 'blockquote')).toBe('|');
  });

  // The heading is a picker, not a toggle: choosing the level you already have
  // must not drop you back to a paragraph. That is what level 0 is for.
  it('keeps a heading when the same level is picked again', () => {
    expect(applied('## |', 'heading2')).toBe('## |');
    expect(applied('## |', 'heading3')).toBe('### |');
  });
});

describe('a line with text', () => {
  it('turns a task line back into plain text', () => {
    // The checkbox and the bullet go together: the button is one toggle.
    expect(applied('- [ ] ta|ak', 'todo')).toBe('ta|ak');
  });

  it('adds a checkbox to a plain line and to a list item', () => {
    expect(applied('ta|ak', 'todo')).toBe('- [ ] ta|ak');
    expect(applied('- ta|ak', 'todo')).toBe('- [ ] ta|ak');
  });

  it('keeps the caret with the text it was in', () => {
    expect(applied('|taak', 'todo')).toBe('- [ ] |taak');
    expect(applied('- [ ] taak|', 'todo')).toBe('taak|');
  });

  it('leaves the list buttons to the design system', () => {
    // Bullet <-> ordered on a line with text already works there, including the
    // numbering across a multi-line selection.
    expect(applied('- pu|nt', 'orderedList')).toBeNull();
    expect(applied('pu|nt', 'bulletList')).toBeNull();
    expect(applied('ci|taat', 'blockquote')).toBeNull();
    expect(applied('een |kop', 'heading2')).toBeNull();
  });
});

describe('a selection across lines', () => {
  it('is left alone', () => {
    const state = EditorState.create({
      doc: 'een\ntwee',
      selection: { anchor: 0, head: 8 },
      extensions: [markdown({ extensions: GFM })],
    });
    expect(linePrefixChange(state, 'bulletList')).toBeNull();
  });
});

describe('indentation', () => {
  it('is kept in front of the marker', () => {
    expect(applied('  - |', 'orderedList')).toBe('  1. |');
    expect(applied('  |', 'bulletList')).toBe('  - |');
  });
});
