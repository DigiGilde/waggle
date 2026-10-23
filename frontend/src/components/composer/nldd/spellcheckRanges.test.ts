import { EditorState } from '@codemirror/state';
import { describe, expect, it } from 'vitest';

import { notProseRanges } from './spellcheckRanges';

/** The text of every range kept out of the spell check. */
function skipped(doc: string): string[] {
  const state = EditorState.create({ doc });
  return notProseRanges(state, [{ from: 0, to: doc.length }]).map(([from, to]) =>
    doc.slice(from, to),
  );
}

describe('notProseRanges', () => {
  it('leaves plain prose alone', () => {
    expect(skipped('Een gewone zin met een tpyfout.')).toEqual([]);
  });

  // NLDD's own spellcheck extension leaves these out since 0.8.94.
  it('leaves code and URLs to NLDD', () => {
    expect(skipped('roep `fetchAll()` aan')).toEqual([]);
    expect(skipped('zie https://example.nl/docs hier')).toEqual([]);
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
