import { markdown } from '@codemirror/lang-markdown';
import { EditorState } from '@codemirror/state';
import { GFM } from '@lezer/markdown';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { notProseRanges } from './spellcheckRanges';

// CodeMirror stops parsing when a Date.now() budget runs out; a frozen clock
// makes the tree depend on the document, not on how busy the machine is.
beforeEach(() => vi.useFakeTimers({ toFake: ['Date'] }));
afterEach(() => vi.useRealTimers());

/** The text of every range kept out of the spell check. */
function skipped(doc: string): string[] {
  const state = EditorState.create({ doc, extensions: [markdown({ extensions: GFM })] });
  return notProseRanges(state, [{ from: 0, to: doc.length }]).map(([from, to]) =>
    doc.slice(from, to),
  );
}

describe('notProseRanges', () => {
  it('leaves plain prose alone', () => {
    expect(skipped('Een gewone zin met een tpyfout.')).toEqual([]);
  });

  it('skips inline code and code blocks', () => {
    expect(skipped('roep `fetchAll()` aan')).toEqual(['`fetchAll()`']);
    expect(skipped('tekst\n\n```py\nprnt("x")\n```')).toEqual(['```py\nprnt("x")\n```']);
  });

  it('skips a URL but not the link text', () => {
    expect(skipped('zie [de handleiding](https://example.nl/docs) hier')).toEqual([
      'https://example.nl/docs',
    ]);
    expect(skipped('zie https://example.nl/docs hier')).toEqual(['https://example.nl/docs']);
  });

  it('skips mentions, channels and shortcodes', () => {
    expect(skipped('hoi @sam.devries, zie ~town-square :thumbsup:')).toEqual([
      '@sam.devries',
      '~town-square',
      ':thumbsup:',
    ]);
  });

  it('does not take an e-mail address or a strikethrough for a mention or channel', () => {
    expect(skipped('mail sam@example.nl')).not.toContain('@example.nl');
    expect(skipped('een ~~weg~~ woord')).toEqual([]);
  });
});
