import { markdown } from '@codemirror/lang-markdown';
import { EditorState } from '@codemirror/state';
import { GFM } from '@lezer/markdown';
import { describe, expect, it } from 'vitest';

import { quoteLineStarts } from './quoteBar';

function starts(doc: string): number[] {
  const state = EditorState.create({ doc, extensions: [markdown({ extensions: GFM })] });
  return quoteLineStarts(state, [{ from: 0, to: doc.length }]);
}

/** Which 0-based lines of `doc` got the bar. */
function markedLines(doc: string): number[] {
  const lineStart = doc.split('\n').reduce<number[]>((acc, line, i) => {
    acc.push(i === 0 ? 0 : acc[i - 1] + doc.split('\n')[i - 1].length + 1);
    return acc;
  }, []);
  return starts(doc).map((at) => lineStart.indexOf(at));
}

describe('quoteLineStarts', () => {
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
});
