import { markdown } from '@codemirror/lang-markdown';
import { EditorState } from '@codemirror/state';
import { GFM } from '@lezer/markdown';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type QuoteLine, quoteLines } from './quoteBar';

// CodeMirror stops parsing when a Date.now() budget runs out; a frozen clock
// makes the tree depend on the document, not on how busy the machine is.
beforeEach(() => vi.useFakeTimers({ toFake: ['Date'] }));
afterEach(() => vi.useRealTimers());

function lines(doc: string, caret = doc.length): QuoteLine[] {
  const state = EditorState.create({
    doc,
    selection: { anchor: caret },
    extensions: [markdown({ extensions: GFM })],
  });
  return quoteLines(state, [{ from: 0, to: doc.length }]);
}

function starts(doc: string): number[] {
  return lines(doc).map((l) => l.at);
}

/** Which 0-based lines of `doc` got the bar. */
function markedLines(doc: string): number[] {
  const lineStart = doc.split('\n').reduce<number[]>((acc, line, i) => {
    acc.push(i === 0 ? 0 : acc[i - 1] + doc.split('\n')[i - 1].length + 1);
    return acc;
  }, []);
  return starts(doc).map((at) => lineStart.indexOf(at));
}

describe('quoteLines', () => {
  it('marks every line of a multi-line quote', () => {
    expect(markedLines('gewoon\n\n> een\n> twee\n\nweer gewoon')).toEqual([2, 3]);
  });

  it('marks a quote the initial parse did not reach', () => {
    expect(starts('gewoon een regel\n'.repeat(400) + '> ver weg')).toHaveLength(1);
  });

  it('marks nothing when there is no quote', () => {
    expect(starts('gewoon\n\nnog een regel')).toEqual([]);
  });

  it('marks a quote that is the whole document', () => {
    expect(markedLines('> alleen dit')).toEqual([0]);
  });

  it('does not mark a line that merely contains a >', () => {
    expect(starts('a > b is waar')).toEqual([]);
  });

  it('returns ascending, deduplicated positions', () => {
    const out = starts('> een\n> twee\n> drie');
    expect(out).toEqual([...new Set(out)].sort((a, b) => a - b));
    expect(out).toHaveLength(3);
  });

  it('flushes a line whose marker is hidden', () => {
    // Caret on "klaar", outside the quote.
    expect(lines('> een\n> twee\n\nklaar')).toEqual([
      { at: 0, depth: 1, flush: true },
      { at: 6, depth: 1, flush: true },
    ]);
  });

  it('keeps the hanging indent on the line the caret is editing', () => {
    // Caret inside "twee": that line shows its `> ` and must keep the gutter.
    expect(lines('> een\n> twee', 9)).toEqual([
      { at: 0, depth: 1, flush: true },
      { at: 6, depth: 1, flush: false },
    ]);
  });

  it('indents by depth, not by whether a space follows the marker', () => {
    expect(lines('>een\n> twee\n\n>> drie\n\nklaar').map((l) => l.depth)).toEqual([1, 1, 2]);
  });
});
