/**
 * What narrows a search besides its words. A person and a channel belong to
 * one Mattermost server, so they carry their account: a search only asks the
 * servers that can hold a match.
 */

export interface SearchFilterPerson {
  accountId: string;
  /** The Mattermost user id. */
  userId: string;
  label: string;
}

export interface SearchFilterChannel {
  accountId: string;
  channelId: string;
  label: string;
}

export type PeriodPreset =
  | 'this-month'
  | 'last-month'
  | 'last-30-days'
  | 'last-6-months'
  | 'last-12-months';

export const PERIOD_PRESETS: readonly { value: PeriodPreset; label: string }[] = [
  { value: 'this-month', label: 'Deze maand' },
  { value: 'last-month', label: 'Vorige maand' },
  { value: 'last-30-days', label: 'Afgelopen 30 dagen' },
  { value: 'last-6-months', label: 'Afgelopen 6 maanden' },
  { value: 'last-12-months', label: 'Afgelopen 12 maanden' },
];

export interface SearchFilters {
  onlyMine: boolean;
  people: SearchFilterPerson[];
  channels: SearchFilterChannel[];
  /** A named period, counted from the day the search runs. The two days are
   *  null with it: `withDays` writes them out. */
  period: PeriodPreset | null;
  /** First and last day, both inclusive, as `YYYY-MM-DD`. */
  dateFrom: string | null;
  dateTo: string | null;
  includeArchived: boolean;
  /** Without the other Dutch forms of the words. */
  exactWords: boolean;
}

/** The endpoint takes no more of either per search. */
export const MAX_FILTER_PICKS = 5;

export const EMPTY_FILTERS: Readonly<SearchFilters> = Object.freeze({
  onlyMine: false,
  people: [],
  channels: [],
  period: null,
  dateFrom: null,
  dateTo: null,
  includeArchived: true,
  exactWords: false,
});

/** Enough to search on without a word. */
export function isNarrowed(f: SearchFilters): boolean {
  return (
    f.onlyMine ||
    f.people.length > 0 ||
    f.channels.length > 0 ||
    f.period !== null ||
    f.dateFrom !== null ||
    f.dateTo !== null
  );
}

function isoDay(d: Date): string {
  const month = String(d.getMonth() + 1).padStart(2, '0');
  return `${d.getFullYear()}-${month}-${String(d.getDate()).padStart(2, '0')}`;
}

/** The same day so many months back, or that month's last day when it is shorter. */
function monthsBack(today: Date, months: number): Date {
  const first = new Date(today.getFullYear(), today.getMonth() - months, 1);
  const lastDay = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
  return new Date(first.getFullYear(), first.getMonth(), Math.min(today.getDate(), lastDay));
}

/** The first and last day of a named period. No last day: up to today. */
export function presetDays(
  preset: PeriodPreset,
  today: Date = new Date(),
): Pick<SearchFilters, 'dateFrom' | 'dateTo'> {
  const [y, m, d] = [today.getFullYear(), today.getMonth(), today.getDate()];
  switch (preset) {
    case 'this-month':
      return { dateFrom: isoDay(new Date(y, m, 1)), dateTo: null };
    case 'last-month':
      return { dateFrom: isoDay(new Date(y, m - 1, 1)), dateTo: isoDay(new Date(y, m, 0)) };
    case 'last-30-days':
      return { dateFrom: isoDay(new Date(y, m, d - 30)), dateTo: null };
    case 'last-6-months':
      return { dateFrom: isoDay(monthsBack(today, 6)), dateTo: null };
    case 'last-12-months':
      return { dateFrom: isoDay(monthsBack(today, 12)), dateTo: null };
  }
}

/** The filters one search runs on: a named period written out as days, so
 *  every page of that search covers the same ones. */
export function withDays(f: SearchFilters, today: Date = new Date()): SearchFilters {
  return f.period ? { ...f, period: null, ...presetDays(f.period, today) } : f;
}

/** Whether two sets of filters ask for the same search. */
export function sameFilters(a: SearchFilters, b: SearchFilters): boolean {
  const picks = (f: SearchFilters) =>
    [
      ...f.people.map((p) => `person:${p.accountId}:${p.userId}`),
      ...f.channels.map((c) => `channel:${c.accountId}:${c.channelId}`),
    ]
      .sort()
      .join(' ');
  return (
    a.onlyMine === b.onlyMine &&
    a.period === b.period &&
    a.dateFrom === b.dateFrom &&
    a.dateTo === b.dateTo &&
    a.includeArchived === b.includeArchived &&
    a.exactWords === b.exactWords &&
    picks(a) === picks(b)
  );
}

export interface FilterToken {
  key: string;
  label: string;
}

function formatDay(day: string): string {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('nl-NL', { dateStyle: 'medium' });
}

function periodLabel(from: string | null, to: string | null): string | null {
  if (from && to) {
    return from === to ? `Op ${formatDay(from)}` : `${formatDay(from)} tot en met ${formatDay(to)}`;
  }
  if (from) return `Vanaf ${formatDay(from)}`;
  if (to) return `Tot en met ${formatDay(to)}`;
  return null;
}

/** One removable label per active filter, in the order the sheet lists them. */
export function filterTokens(f: SearchFilters): FilterToken[] {
  const tokens: FilterToken[] = [];
  if (f.onlyMine) tokens.push({ key: 'mine', label: 'Alleen mijn berichten' });
  for (const p of f.people) {
    tokens.push({ key: `person:${p.accountId}:${p.userId}`, label: `Van ${p.label}` });
  }
  for (const c of f.channels) {
    tokens.push({ key: `channel:${c.accountId}:${c.channelId}`, label: `In ${c.label}` });
  }
  const period = f.period
    ? PERIOD_PRESETS.find((p) => p.value === f.period)?.label
    : periodLabel(f.dateFrom, f.dateTo);
  if (period) tokens.push({ key: 'period', label: period });
  if (!f.includeArchived) tokens.push({ key: 'archived', label: 'Zonder gearchiveerde kanalen' });
  if (f.exactWords) tokens.push({ key: 'exact', label: 'Precies wat ik typ' });
  return tokens;
}

export function withoutToken(f: SearchFilters, key: string): SearchFilters {
  if (key === 'mine') return { ...f, onlyMine: false };
  if (key === 'period') return { ...f, period: null, dateFrom: null, dateTo: null };
  if (key === 'archived') return { ...f, includeArchived: true };
  if (key === 'exact') return { ...f, exactWords: false };
  return {
    ...f,
    people: f.people.filter((p) => `person:${p.accountId}:${p.userId}` !== key),
    channels: f.channels.filter((c) => `channel:${c.accountId}:${c.channelId}` !== key),
  };
}

/** The filter fields of one account's search request. */
export interface AccountFilters {
  from_user_ids: string[];
  only_mine: boolean;
  channel_ids: string[];
  date_from: string | null;
  date_to: string | null;
  include_archived: boolean;
  exact_words: boolean;
}

/**
 * The filters as one server takes them, or null when that server cannot hold a
 * match: every person or every channel asked for lives on another one. A named
 * period has to be written out first (`withDays`).
 */
export function accountFilters(f: SearchFilters, accountId: string): AccountFilters | null {
  const people = f.people.filter((p) => p.accountId === accountId);
  const channels = f.channels.filter((c) => c.accountId === accountId);
  if (f.people.length > 0 && people.length === 0) return null;
  if (f.channels.length > 0 && channels.length === 0) return null;
  return {
    from_user_ids: people.map((p) => p.userId),
    only_mine: f.onlyMine,
    channel_ids: channels.map((c) => c.channelId),
    date_from: f.dateFrom,
    date_to: f.dateTo,
    include_archived: f.includeArchived,
    exact_words: f.exactWords,
  };
}
