import { describe, expect, it } from 'vitest';

import { emptyMessage } from './typeaheadMessages';

describe('emptyMessage', () => {
  it('keeps the existing guidance when there is no hint', () => {
    expect(emptyMessage('channel', false, null)).toBe('Begin met typen om een kanaal te vinden');
    expect(emptyMessage('channel', true, null)).toBe('Geen kanalen gevonden');
    expect(emptyMessage('mention', false, null)).toBe(
      'Begin met typen om iemand te vinden in dit kanaal',
    );
    expect(emptyMessage('mention', true, null)).toBe('Geen personen in dit kanaal gevonden');
    expect(emptyMessage('emoji', false, null)).toBe('Geen emoji gevonden');
  });

  it('replaces the @ empty state with the hint, typed query or not', () => {
    const hint = 'Kies eerst een kanaal bij Aan';
    for (const hasQuery of [false, true]) {
      expect(emptyMessage('mention', hasQuery, hint)).toBe(hint);
    }
  });

  it('leaves ~ alone: it searches every team, so it needs no chosen channel', () => {
    const hint = 'Kies eerst een kanaal bij Aan';
    expect(emptyMessage('channel', false, hint)).toBe('Begin met typen om een kanaal te vinden');
    expect(emptyMessage('channel', true, hint)).toBe('Geen kanalen gevonden');
  });

  it('leaves emoji alone: it needs no channel', () => {
    expect(emptyMessage('emoji', true, 'Kies eerst een kanaal bij Aan')).toBe(
      'Geen emoji gevonden',
    );
  });
});
