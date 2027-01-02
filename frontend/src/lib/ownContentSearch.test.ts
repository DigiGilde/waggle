import { describe, expect, it } from 'vitest';

import type { Card, Draft, ScheduledPost } from '../types/api';
import { excerptAround, matchesOwnQuery, parseOwnQuery, searchOwnContent } from './ownContentSearch';

const note = (id: string, notes: string | null, updated_at = '2026-12-01T10:00:00Z') =>
  ({ id, notes, updated_at }) as Card;
const draft = (id: string, content: string, updated_at = '2026-12-01T10:00:00Z') =>
  ({ id, content, updated_at }) as Draft;
const post = (id: string, content: string, updated_at = '2026-12-01T10:00:00Z') =>
  ({ id, content, updated_at, state: 'scheduled' }) as ScheduledPost;

const word = (text: string) => ({ text, open: false });

function matches(query: string, text: string | null): boolean {
  const parsed = parseOwnQuery(query);
  return !!parsed && matchesOwnQuery(text, parsed);
}

describe('parseOwnQuery', () => {
  it('reads words, phrases, exclusions and a trailing star, in lower case', () => {
    expect(parseOwnQuery('  Notaris "De  Lange zin" -weg -"niet dit" begin* ')).toEqual({
      terms: ['notaris', 'de lange zin', 'begin'],
      excluded: [word('weg'), word('niet dit')],
    });
  });

  it('keeps apart an excluded word and an excluded start of a word', () => {
    expect(parseOwnQuery('notaris -bel -bel* -"bel*"')?.excluded).toEqual([
      word('bel'),
      { text: 'bel', open: true },
      word('bel*'),
    ]);
  });

  it.each(['', '   ', 'n', ' é ', '🙂', '"', '""', '-', '*', '-*', '-notaris', '"n"'])(
    'finds too little to match on in %j',
    (query) => expect(parseOwnQuery(query)).toBeNull(),
  );

  it('counts the terms together, in code points', () => {
    expect(parseOwnQuery('a b')).toEqual({ terms: ['a', 'b'], excluded: [] });
    expect(parseOwnQuery('🙂🙂')).toEqual({ terms: ['🙂🙂'], excluded: [] });
  });

  it.each([
    'notaris in:algemeen', 'From:noor notaris', 'before:2026-12-01 notaris', 'notaris after: 2026-12-01',
    'on:2026-12-01 notaris', 'notaris -from:noor', 'in:"algemeen overleg" notaris',
    'channel:algemeen notaris', 'notaris ext:pdf',
  ])('leaves %j to Mattermost', (query) => expect(parseOwnQuery(query)).toBeNull());

  it('takes a modifier in a phrase or inside a word as text', () => {
    expect(parseOwnQuery('"in: afwachting"')?.terms).toEqual(['in: afwachting']);
    expect(parseOwnQuery('begin:nu')?.terms).toEqual(['begin:nu']);
  });

  it('reads a quote that is not closed yet to the end, so closing it changes nothing', () => {
    expect(parseOwnQuery('bel "de notaris')).toEqual({ terms: ['bel', 'de notaris'], excluded: [] });
    expect(parseOwnQuery('notaris -"nog be')).toEqual({ terms: ['notaris'], excluded: [word('nog be')] });
    expect(parseOwnQuery('-"nog be')).toBeNull();
  });

  it('reads the curly quotes a phone types as quotes', () => {
    expect(parseOwnQuery('\u201cde notaris\u201d -\u201eniet dit\u201d')).toEqual({
      terms: ['de notaris'],
      excluded: [word('niet dit')],
    });
  });
});

describe('matchesOwnQuery', () => {
  it('wants every term somewhere in the text, whatever the case', () => {
    expect(matches('BEL notar', 'Notarissen terugbellen')).toBe(true);
    expect(matches('bel begroting', 'Notarissen terugbellen')).toBe(false);
  });

  it('wants a phrase in one piece, a line break in it or not', () => {
    expect(matches('"de notaris"', 'Bel de\n  notaris')).toBe(true);
    expect(matches('"de notaris"', 'de andere notaris')).toBe(false);
  });

  it('drops a text with an excluded word or phrase', () => {
    expect(matches('notaris -klaar', 'Notaris gebeld, KLAAR')).toBe(false);
    expect(matches('notaris -"nog bellen"', 'Notaris nog  bellen')).toBe(false);
    expect(matches('notaris -klaar', 'Notaris bellen')).toBe(true);
  });

  it('keeps a text in which the excluded word is only part of another word', () => {
    expect(matches('notaris -bel', 'Notaris: belangrijk, stukken nasturen')).toBe(true);
    expect(matches('notaris -in', 'Notaris: vergadering, begin')).toBe(true);
    expect(matches('notaris -een', 'Notaris, geen probleem')).toBe(true);
    expect(matches('notaris -"nog bel"', 'Notaris nog bellen')).toBe(true);

    expect(matches('notaris -bel', 'Notaris, bel morgen')).toBe(false);
    expect(matches('notaris -bel', 'Notaris (BEL!)')).toBe(false);
    expect(matches('notaris -één', 'Notaris, niet één keer')).toBe(false);
    expect(matches('notaris -2026', 'Notaris, akte 2026')).toBe(false);
  });

  it('drops a text in which a word starts with an excluded word that ends in a star', () => {
    expect(matches('notaris -bel*', 'Notaris: belangrijk')).toBe(false);
    expect(matches('notaris -bel*', 'Notaris: het label')).toBe(true);
  });

  it('takes regex characters in an excluded word or phrase literally', () => {
    expect(matches('notaris -c++', 'Notaris kent C++ goed')).toBe(false);
    expect(matches('notaris -c++', 'Notaris kent c niet')).toBe(true);
    expect(matches('notaris -"(concept)"', 'Notaris x(concept)')).toBe(false);
    expect(matches('notaris -a.b', 'Notaris axb')).toBe(true);
  });

  it('finds non-ASCII however the accent is written', () => {
    expect(matches('ÉÉN', 'nog één ding')).toBe(true);
    expect(matches('één', 'nog één ding'.normalize('NFD'))).toBe(true);
  });

  it('takes regex characters literally', () => {
    expect(matches('a.b*(', 'zie a.b*(c)')).toBe(true);
    expect(matches('a.b*(', 'zie axbbb')).toBe(false);
  });

  it.each([null, '', '   \n'])('finds nothing in %j', (text) => expect(matches('notaris', text)).toBe(false));
});

describe('excerptAround', () => {
  it('puts a short text on one line, whole', () => {
    expect(excerptAround('  Bel de\n\n notaris\t"morgen"  ', 'notaris')).toBe('Bel de notaris "morgen"');
  });

  it.each([
    ['the start', `notaris ${'woord '.repeat(2000)}`, /^notaris .*[^…]…$/],
    ['the middle', `${'woord '.repeat(2000)}notaris ${'woord '.repeat(2000)}`, /^…woord .*notaris .*…$/],
    ['the end', `${'woord '.repeat(2000)}notaris`, /^…woord .*notaris$/],
  ])('cuts a very long note around a match at %s', (_, text, expected) => {
    const excerpt = excerptAround(text, 'notaris');
    expect(excerpt).toMatch(expected);
    expect([...excerpt].length).toBeLessThanOrEqual(120);
    expect([...excerpt].length).toBeGreaterThan(90);
  });

  it('goes around the first match, and takes regex characters literally', () => {
    const excerpt = excerptAround(`${'x '.repeat(200)}a.b*(1 ${'y '.repeat(200)}a.b*(2`, 'a.b*(');
    expect(excerpt).toContain('a.b*(1');
    expect(excerpt).not.toContain('a.b*(2');
  });

  it('cuts no emoji in half', () => {
    const excerpt = excerptAround(`${'🙂'.repeat(300)}één${'🙂'.repeat(300)}`, 'één');
    expect(excerpt).toMatch(/^…(🙂)+één(🙂)+…$/u);
  });

  it('keeps a match in view inside a word longer than the row', () => {
    expect(excerptAround(`${'a'.repeat(500)}notaris${'b'.repeat(500)}`, 'notaris')).toContain('notaris');
  });

  it('keeps what stands before the match when that is one long word', () => {
    const excerpt = excerptAround(`https://example.com/${'a'.repeat(300)} notaris`, 'notaris');
    expect(excerpt).toMatch(/^\u2026a+ notaris$/);
    expect([...excerpt].length).toBeGreaterThan(90);
  });

  it('finds the match as the search did, a Greek word that ends in a capital sigma too', () => {
    const text = `${'woord '.repeat(40)}\u039f\u0394\u039f\u03a3 ${'woord '.repeat(40)}`;
    const [found] = searchOwnContent('\u039f\u0394\u039f\u03a3', { notes: [note('n1', text)], drafts: [], posts: [] });
    expect(found.excerpt).toContain('\u039f\u0394\u039f\u03a3');
  });

  it('keeps the match in view after letters that grow in lower case', () => {
    const text = `${'\u0130'.repeat(60)} ${'woord '.repeat(20)}notaris ${'woord '.repeat(40)}`;
    expect(excerptAround(text, 'notaris')).toContain('notaris');
  });
});

describe('searchOwnContent', () => {
  it('merges the three kinds, last changed first', () => {
    const found = searchOwnContent('notaris', {
      notes: [note('n1', 'notaris een', '2026-12-01T10:00:00Z'), note('n2', 'iets anders'), note('n3', null)],
      drafts: [draft('d1', 'notaris twee', '2026-12-03T10:00:00.123456Z')],
      // 09:30 UTC, though the text sorts after the note's.
      posts: [post('p1', 'notaris drie', '2026-12-01T10:30:00+01:00')],
    });
    expect(found.map((m) => [m.kind, m.item.id, m.excerpt])).toEqual([
      ['draft', 'd1', 'notaris twee'],
      ['note', 'n1', 'notaris een'],
      ['post', 'p1', 'notaris drie'],
    ]);
  });

  it('puts the excerpt around the first term', () => {
    const text = `begroting ${'woord '.repeat(100)}notaris`;
    const [found] = searchOwnContent('notaris begroting', { notes: [note('n1', text)], drafts: [], posts: [] });
    expect(found.excerpt).toMatch(/^….*notaris$/);
  });

  it('finds nothing without a query', () => {
    expect(searchOwnContent('', { notes: [note('n1', 'notaris')], drafts: [], posts: [] })).toEqual([]);
  });
});
