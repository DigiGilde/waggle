import { describe, expect, it } from 'vitest';

import {
  EMPTY_FILTERS,
  accountFilters,
  filterTokens,
  isNarrowed,
  presetDays,
  sameFilters,
  withDays,
  withoutToken,
  type PeriodPreset,
  type SearchFilters,
} from './searchFilters';

const day = (iso: string) => {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('nl-NL', { dateStyle: 'medium' });
};

const FULL: SearchFilters = {
  onlyMine: true,
  people: [
    { accountId: 'a1', userId: 'u1', label: 'Noor de Vries' },
    { accountId: 'a2', userId: 'u2', label: 'Sam' },
  ],
  channels: [{ accountId: 'a1', channelId: 'c1', label: 'Ops algemeen' }],
  period: null,
  dateFrom: '2025-01-06',
  dateTo: '2025-02-20',
  includeArchived: false,
  exactWords: true,
};

describe('isNarrowed', () => {
  it('is false for the empty filters, archived channels included or not', () => {
    expect(isNarrowed(EMPTY_FILTERS)).toBe(false);
    expect(isNarrowed({ ...EMPTY_FILTERS, includeArchived: false })).toBe(false);
  });

  it('is false for only the words as typed: that says how to search, not what for', () => {
    expect(isNarrowed({ ...EMPTY_FILTERS, exactWords: true })).toBe(false);
  });

  it.each<Partial<SearchFilters>>([
    { onlyMine: true },
    { people: FULL.people },
    { channels: FULL.channels },
    { period: 'last-month' },
    { dateFrom: '2025-01-06' },
    { dateTo: '2025-01-06' },
  ])('is true with %o', (part) => {
    expect(isNarrowed({ ...EMPTY_FILTERS, ...part })).toBe(true);
  });
});

describe('presetDays', () => {
  it.each<[PeriodPreset, string, string | null]>([
    ['this-month', '2026-12-01', null],
    ['last-month', '2026-11-01', '2026-11-30'],
    ['last-30-days', '2026-11-23', null],
    ['last-6-months', '2026-06-23', null],
    ['last-12-months', '2025-12-23', null],
  ])('%s on 23 December 2026', (preset, dateFrom, dateTo) => {
    expect(presetDays(preset, new Date(2026, 11, 23, 15, 30))).toEqual({ dateFrom, dateTo });
  });

  it('crosses the year in January', () => {
    const today = new Date(2026, 0, 10);
    expect(presetDays('last-month', today)).toEqual({ dateFrom: '2025-12-01', dateTo: '2025-12-31' });
    expect(presetDays('last-30-days', today)).toEqual({ dateFrom: '2025-12-11', dateTo: null });
    expect(presetDays('last-6-months', today)).toEqual({ dateFrom: '2025-07-10', dateTo: null });
  });

  it('ends a month back on its last day when that month is shorter', () => {
    expect(presetDays('last-6-months', new Date(2026, 7, 31))).toEqual({
      dateFrom: '2026-02-28',
      dateTo: null,
    });
    expect(presetDays('last-12-months', new Date(2028, 1, 29))).toEqual({
      dateFrom: '2027-02-28',
      dateTo: null,
    });
    expect(presetDays('last-month', new Date(2028, 2, 31))).toEqual({
      dateFrom: '2028-02-01',
      dateTo: '2028-02-29',
    });
  });

  it('reads the day in local time, also just after midnight', () => {
    expect(presetDays('this-month', new Date(2026, 2, 1, 0, 5))).toEqual({
      dateFrom: '2026-03-01',
      dateTo: null,
    });
  });
});

describe('withDays', () => {
  it('writes a named period out as days and drops the name', () => {
    const f = { ...FULL, period: 'last-month' as const, dateFrom: null, dateTo: null };
    expect(withDays(f, new Date(2026, 11, 23))).toEqual({
      ...FULL,
      period: null,
      dateFrom: '2026-11-01',
      dateTo: '2026-11-30',
    });
    expect(f.period).toBe('last-month');
  });

  it('hands back filters without a named period as they are', () => {
    expect(withDays(FULL)).toBe(FULL);
  });
});

describe('sameFilters', () => {
  it('holds for a copy, whatever the order of the people and channels', () => {
    const copy: SearchFilters = {
      ...FULL,
      people: [...FULL.people].reverse().map((p) => ({ ...p, label: 'anders' })),
      channels: FULL.channels.map((c) => ({ ...c })),
    };
    expect(sameFilters(FULL, copy)).toBe(true);
    expect(sameFilters(EMPTY_FILTERS, { ...EMPTY_FILTERS })).toBe(true);
  });

  it.each<Partial<SearchFilters>>([
    { onlyMine: false },
    { people: [FULL.people[0]] },
    { people: [FULL.people[0], { ...FULL.people[1], accountId: 'a1' }] },
    { channels: [] },
    { channels: [{ ...FULL.channels[0], channelId: 'c2' }] },
    { period: 'last-month' },
    { dateFrom: null },
    { dateTo: '2025-02-21' },
    { includeArchived: true },
    { exactWords: false },
  ])('does not hold with %o', (part) => {
    expect(sameFilters(FULL, { ...FULL, ...part })).toBe(false);
  });
});

describe('filterTokens', () => {
  it('has no token for the empty filters', () => {
    expect(filterTokens(EMPTY_FILTERS)).toEqual([]);
  });

  it('lists every active filter in the order of the sheet', () => {
    expect(filterTokens(FULL)).toEqual([
      { key: 'mine', label: 'Alleen mijn berichten' },
      { key: 'person:a1:u1', label: 'Van Noor de Vries' },
      { key: 'person:a2:u2', label: 'Van Sam' },
      { key: 'channel:a1:c1', label: 'In Ops algemeen' },
      { key: 'period', label: `${day('2025-01-06')} tot en met ${day('2025-02-20')}` },
      { key: 'archived', label: 'Zonder gearchiveerde kanalen' },
      { key: 'exact', label: 'Precies wat ik typ' },
    ]);
  });

  it.each([
    ['2025-01-06', null, `Vanaf ${day('2025-01-06')}`],
    [null, '2025-01-06', `Tot en met ${day('2025-01-06')}`],
    ['2025-01-06', '2025-01-06', `Op ${day('2025-01-06')}`],
  ])('words the period %s to %s', (dateFrom, dateTo, label) => {
    expect(filterTokens({ ...EMPTY_FILTERS, dateFrom, dateTo })).toEqual([{ key: 'period', label }]);
  });

  it.each<[PeriodPreset, string]>([
    ['this-month', 'Deze maand'],
    ['last-month', 'Vorige maand'],
    ['last-30-days', 'Afgelopen 30 dagen'],
    ['last-6-months', 'Afgelopen 6 maanden'],
    ['last-12-months', 'Afgelopen 12 maanden'],
  ])('names the period %s as the sheet does', (period, label) => {
    expect(filterTokens({ ...EMPTY_FILTERS, period })).toEqual([{ key: 'period', label }]);
  });

  it('reads a day in local time, not as UTC midnight', () => {
    const [token] = filterTokens({ ...EMPTY_FILTERS, dateFrom: '2025-03-01', dateTo: null });
    expect(token.label).toBe(`Vanaf ${new Date(2025, 2, 1).toLocaleDateString('nl-NL', { dateStyle: 'medium' })}`);
  });
});

describe('withoutToken', () => {
  it('takes away exactly the filter behind each token', () => {
    let f = FULL;
    for (const { key } of filterTokens(FULL)) {
      const before = filterTokens(f).length;
      f = withoutToken(f, key);
      expect(filterTokens(f).map((t) => t.key)).not.toContain(key);
      expect(filterTokens(f)).toHaveLength(before - 1);
    }
    expect(f).toEqual(EMPTY_FILTERS);
  });

  it('takes a named period away', () => {
    const f: SearchFilters = { ...EMPTY_FILTERS, period: 'last-30-days' };
    expect(withoutToken(f, 'period')).toEqual(EMPTY_FILTERS);
  });

  it('keeps the person with the same id on another server', () => {
    const f: SearchFilters = {
      ...EMPTY_FILTERS,
      people: [
        { accountId: 'a1', userId: 'u1', label: 'Noor' },
        { accountId: 'a2', userId: 'u1', label: 'Noor' },
      ],
    };
    expect(withoutToken(f, 'person:a1:u1').people).toEqual([f.people[1]]);
  });

  it('leaves the filters alone for a key it does not know', () => {
    expect(withoutToken(FULL, 'nope')).toEqual(FULL);
  });
});

describe('accountFilters', () => {
  it('hands one server its own people and channels', () => {
    expect(accountFilters(FULL, 'a1')).toEqual({
      from_user_ids: ['u1'],
      only_mine: true,
      channel_ids: ['c1'],
      date_from: '2025-01-06',
      date_to: '2025-02-20',
      include_archived: false,
      exact_words: true,
    });
  });

  it('skips a server none of the channels are on', () => {
    expect(accountFilters(FULL, 'a2')).toBeNull();
  });

  it('skips a server none of the people are on', () => {
    expect(accountFilters({ ...EMPTY_FILTERS, people: [FULL.people[0]] }, 'a2')).toBeNull();
  });

  it('asks every server when no person or channel is named', () => {
    expect(accountFilters({ ...EMPTY_FILTERS, dateFrom: '2025-01-06' }, 'a9')).toEqual({
      from_user_ids: [],
      only_mine: false,
      channel_ids: [],
      date_from: '2025-01-06',
      date_to: null,
      include_archived: true,
      exact_words: false,
    });
  });
});
