import { markdown } from '@codemirror/lang-markdown';
import { syntaxTree } from '@codemirror/language';
import { EditorSelection, EditorState, type TransactionSpec } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { GFM } from '@lezer/markdown';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  findNotesMarks,
  isHighlightActive,
  isUnderlineActive,
  notesMarkRanges,
  toggleHighlight,
  toggleNotesMark,
  toggleUnderline,
} from './notesMarks';

// CodeMirror stops parsing when a Date.now() budget runs out; a frozen clock
// makes the tree depend on the document, not on how busy the machine is.
beforeEach(() => vi.useFakeTimers({ toFake: ['Date'] }));
afterEach(() => vi.useRealTimers());

/** Same language config as nldd-rich-text-editor uses, so the tree matches. */
function stateFor(doc: string, anchor = doc.length, head = anchor, readOnly = false) {
  return EditorState.create({
    doc,
    selection: { anchor, head },
    extensions: [markdown({ extensions: GFM }), EditorState.readOnly.of(readOnly)],
  });
}

const whole = (doc: string) => [{ from: 0, to: doc.length }];

/** Node names the parser produces, in document order. */
function nodeNames(doc: string): string[] {
  const out: string[] = [];
  syntaxTree(stateFor(doc)).iterate({ enter: (n) => void out.push(n.name) });
  return out;
}

/**
 * The commands touch `state`, `dispatch` and `focus` and nothing else - that is
 * their contract - so a stub is enough and the state transitions stay real.
 */
function fakeView(state: EditorState) {
  let current = state;
  const view = {
    get state() {
      return current;
    },
    dispatch: (tr: TransactionSpec) => {
      current = current.update(tr).state;
    },
    focus: () => {},
  };
  return { view: view as unknown as EditorView, current: () => current };
}

// The allowlist in `renderSafeMarkdown` already has `u` and `mark`. Not
// asserted here: DOMPurify does not filter under happy-dom (measured: with
// ALLOWED_TAGS ['p','u'] it still returns `<i>` and drops `<p>`).

describe('the parse tree the matching relies on', () => {
  it('gives inline HTML one HTMLTag leaf per tag, with nothing spanning the pair', () => {
    const doc = 'een <u>onder</u> streept';
    expect(nodeNames(doc)).toEqual(['Document', 'Paragraph', 'HTMLTag', 'HTMLTag']);
    const tags: string[] = [];
    syntaxTree(stateFor(doc)).iterate({
      enter: (n) => {
        if (n.name === 'HTMLTag') tags.push(doc.slice(n.from, n.to));
      },
    });
    expect(tags).toEqual(['<u>', '</u>']);
  });

  it('parses a tag alone on its line as an opaque HTMLBlock with no HTMLTag children', () => {
    expect(nodeNames('<u>\ntekst\n</u>\n')).toEqual(['Document', 'HTMLBlock']);
  });
});

describe('findNotesMarks', () => {
  it('matches an underline pair and reports the content between the tags', () => {
    const doc = 'een <u>onder</u> streept';
    expect(findNotesMarks(stateFor(doc), whole(doc))).toEqual([
      { name: 'u', open: { from: 4, to: 7 }, close: { from: 12, to: 16 } },
    ]);
  });

  it('matches a highlight pair', () => {
    const doc = 'een <mark>geel</mark> stuk';
    expect(findNotesMarks(stateFor(doc), whole(doc))).toEqual([
      { name: 'mark', open: { from: 4, to: 10 }, close: { from: 14, to: 21 } },
    ]);
  });

  it('spans markdown nested inside the pair', () => {
    // `<u>a **b** c</u>`: the emphasis is a sibling of the tags in the tree, so
    // the pair has to be matched over it, not through it.
    const doc = '<u>a **b** c</u>';
    expect(nodeNames(doc)).toContain('StrongEmphasis');
    const [pair] = findNotesMarks(stateFor(doc), whole(doc));
    expect(doc.slice(pair.open.to, pair.close.from)).toBe('a **b** c');
  });

  it('nests a highlight inside an underline', () => {
    const doc = '<u>een <mark>x</mark> twee</u>';
    const pairs = findNotesMarks(stateFor(doc), whole(doc));
    expect(pairs.map((p) => p.name)).toEqual(['u', 'mark']);
    expect(doc.slice(pairs[0].open.to, pairs[0].close.from)).toBe('een <mark>x</mark> twee');
    expect(doc.slice(pairs[1].open.to, pairs[1].close.from)).toBe('x');
  });

  it('matches crossed tags by name rather than dropping both', () => {
    const doc = '<u>a <mark>b</u> c</mark>';
    const pairs = findNotesMarks(stateFor(doc), whole(doc));
    expect(pairs.map((p) => p.name)).toEqual(['u', 'mark']);
    expect(doc.slice(pairs[0].open.to, pairs[0].close.from)).toBe('a <mark>b');
    expect(doc.slice(pairs[1].open.to, pairs[1].close.from)).toBe('b</u> c');
  });

  it('ignores an unbalanced tag', () => {
    for (const doc of ['<u>geen eind', 'los </u> eind', '<u>a</mark>']) {
      expect(findNotesMarks(stateFor(doc), whole(doc))).toEqual([]);
    }
  });

  it('skips a pair that parsed as an HTMLBlock', () => {
    const doc = '<u>\ntekst\n</u>\n';
    expect(findNotesMarks(stateFor(doc), whole(doc))).toEqual([]);
  });

  it('ignores tags inside code, which the parser never reports as HTMLTag', () => {
    for (const doc of ['`<u>code</u>`', '```\n<u>x</u>\n```\n']) {
      expect(findNotesMarks(stateFor(doc), whole(doc))).toEqual([]);
    }
  });

  it('leaves other HTML alone', () => {
    const doc = 'een <b>vet</b> woord';
    expect(nodeNames(doc)).toContain('HTMLTag');
    expect(findNotesMarks(stateFor(doc), whole(doc))).toEqual([]);
  });
});

describe('notesMarkRanges', () => {
  it('styles the content and hides both tags', () => {
    const doc = 'een <u>onder</u> streept';
    const ranges = notesMarkRanges(stateFor(doc, 0), whole(doc), true);
    const styled = ranges.filter((r) => r.deco.spec.class);
    const hiddenRanges = ranges.filter((r) => !r.deco.spec.class);
    expect(styled).toHaveLength(1);
    expect([styled[0].from, styled[0].to]).toEqual([7, 12]);
    expect(styled[0].deco.spec.class).toBe('cm-wg-u');
    expect(hiddenRanges.map((r) => [r.from, r.to])).toEqual([
      [4, 7],
      [12, 16],
    ]);
  });

  it('uses a distinct class for a highlight', () => {
    const doc = 'een <mark>geel</mark> stuk';
    const styled = notesMarkRanges(stateFor(doc, 0), whole(doc), true).filter((r) => r.deco.spec.class);
    expect(styled.map((r) => r.deco.spec.class)).toEqual(['cm-wg-mark']);
  });

  it('keeps the tags visible while the caret is in the pair', () => {
    const doc = 'een <u>onder</u> streept';
    // caret inside "onder"
    expect(notesMarkRanges(stateFor(doc, 9), whole(doc), true).every((r) => r.deco.spec.class)).toBe(true);
    // caret before the pair: tags hidden again
    expect(notesMarkRanges(stateFor(doc, 0), whole(doc), true).some((r) => !r.deco.spec.class)).toBe(true);
  });

  it('reveals only the pair being edited', () => {
    const doc = '<u>a</u> en <u>b</u>';
    // caret in the first pair; the second keeps its tags hidden.
    const hiddenRanges = notesMarkRanges(stateFor(doc, 4), whole(doc), true).filter(
      (r) => !r.deco.spec.class,
    );
    expect(hiddenRanges.map((r) => [r.from, r.to])).toEqual([
      [12, 15],
      [16, 20],
    ]);
  });

  it('hides the tags around the caret when the editor is not being typed in', () => {
    const doc = 'een <u>onder</u> streept';
    const hiddenRanges = notesMarkRanges(stateFor(doc, 9), whole(doc), false).filter(
      (r) => !r.deco.spec.class,
    );
    expect(hiddenRanges.map((r) => [r.from, r.to])).toEqual([
      [4, 7],
      [12, 16],
    ]);
  });

  it('emits nothing for an empty pair, so it does not vanish from the screen', () => {
    const doc = 'x <u></u> y';
    expect(findNotesMarks(stateFor(doc, 0), whole(doc))).toHaveLength(1);
    expect(notesMarkRanges(stateFor(doc, 0), whole(doc), true)).toEqual([]);
  });
});

describe('toggle commands', () => {
  it('wraps the selection and unwraps back to the byte-identical original', () => {
    for (const [name, open] of [
      ['u', '<u>'],
      ['mark', '<mark>'],
    ] as const) {
      const doc = 'een woord hier';
      const { view, current } = fakeView(stateFor(doc, 4, 9));
      expect(toggleNotesMark(view, name)).toBe(true);
      expect(current().doc.toString()).toBe(`een ${open}woord</${name}> hier`);
      // The selection still covers exactly the wrapped text.
      expect(current().sliceDoc(current().selection.main.from, current().selection.main.to)).toBe('woord');

      expect(toggleNotesMark(view, name)).toBe(true);
      expect(current().doc.toString()).toBe(doc);
      expect([current().selection.main.from, current().selection.main.to]).toEqual([4, 9]);
    }
  });

  it('wraps an empty selection and puts the caret between the tags', () => {
    const { view, current } = fakeView(stateFor('ab', 1));
    toggleUnderline(view);
    expect(current().doc.toString()).toBe('a<u></u>b');
    expect(current().selection.main.head).toBe(4);
    // And toggling again removes what it inserted.
    toggleUnderline(view);
    expect(current().doc.toString()).toBe('ab');
  });

  it('unwraps from a caret inside the pair, not only from a full selection', () => {
    const { view, current } = fakeView(stateFor('<u>woord</u>', 5));
    toggleUnderline(view);
    expect(current().doc.toString()).toBe('woord');
    expect(current().selection.main.head).toBe(2);
  });

  it('strips the innermost pair when two of the same nest', () => {
    const doc = '<u>a <u>b</u> c</u>';
    const { view, current } = fakeView(stateFor(doc, 8));
    toggleUnderline(view);
    expect(current().doc.toString()).toBe('<u>a b c</u>');
  });

  it('wraps outside the pair instead of unwrapping it', () => {
    const doc = '<u>a</u>b';
    const { view, current } = fakeView(stateFor(doc, 8, 9));
    toggleUnderline(view);
    expect(current().doc.toString()).toBe('<u>a</u><u>b</u>');
  });

  it('keeps the two marks independent', () => {
    const { view, current } = fakeView(stateFor('woord', 0, 5));
    toggleUnderline(view);
    toggleHighlight(view);
    expect(current().doc.toString()).toBe('<u><mark>woord</mark></u>');
    toggleHighlight(view);
    expect(current().doc.toString()).toBe('<u>woord</u>');
  });

  it('unwraps one pair once when two cursors sit inside it', () => {
    const doc = '<u>abcdef</u>';
    // allowMultipleSelections is off by default, and without it `update` quietly
    // reduces the selection to its main range - the test would then be a
    // single-cursor test wearing a different name.
    const multi = EditorState.create({
      doc,
      extensions: [markdown({ extensions: GFM }), EditorState.allowMultipleSelections.of(true)],
      selection: EditorSelection.create([EditorSelection.cursor(4), EditorSelection.cursor(7)]),
    });
    const { view, current } = fakeView(multi);
    toggleUnderline(view);
    expect(current().doc.toString()).toBe('abcdef');
    expect(current().selection.ranges.map((r) => r.head)).toEqual([1, 4]);
  });

  it('refuses to write to a read-only view', () => {
    const doc = 'woord';
    const { view, current } = fakeView(stateFor(doc, 0, 5, true));
    expect(toggleUnderline(view)).toBe(false);
    expect(toggleHighlight(view)).toBe(false);
    expect(current().doc.toString()).toBe(doc);
  });
});

describe('active predicates', () => {
  it('is active anywhere inside the pair, including at either content edge', () => {
    const doc = 'een <u>onder</u> streept';
    for (const at of [7, 9, 12]) {
      expect(isUnderlineActive(stateFor(doc, at))).toBe(true);
    }
  });

  it('is off just outside the pair', () => {
    const doc = 'een <u>onder</u> streept';
    // Between the `<` and the content, and immediately after the closing tag.
    for (const at of [4, 6, 16, 17]) {
      expect(isUnderlineActive(stateFor(doc, at))).toBe(false);
    }
  });

  it('is off when the selection is only half inside', () => {
    const doc = 'een <u>onder</u> streept';
    expect(isUnderlineActive(stateFor(doc, 9, 20))).toBe(false);
    expect(isUnderlineActive(stateFor(doc, 0, 9))).toBe(false);
    expect(isUnderlineActive(stateFor(doc, 7, 12))).toBe(true);
  });

  it('reports each mark separately', () => {
    const doc = '<u>a</u> <mark>b</mark>';
    expect(isUnderlineActive(stateFor(doc, 4))).toBe(true);
    expect(isHighlightActive(stateFor(doc, 4))).toBe(false);
    expect(isHighlightActive(stateFor(doc, 16))).toBe(true);
    expect(isUnderlineActive(stateFor(doc, 16))).toBe(false);
  });
});
