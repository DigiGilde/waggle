/** One search on one Mattermost server. The state around it lives in
 *  `stores/searchSession.ts`. */
import type { AccountFilters, SearchFilters } from '../lib/searchFilters';
import type { SearchRequest, SearchResponse } from '../types/api';
import { api } from './client';

export interface AccountQuery {
  terms: string;
  filters: AccountFilters;
}

export interface SearchAccountOptions {
  /** Seconds east of UTC, the same for every page of one search. */
  timeZoneOffset: number;
  /** The `older_cursor` of the page before this one. */
  olderThan?: string;
}

/** POST, so the words travel in the body and never in a URL. */
export function searchAccount(
  accountId: string,
  query: AccountQuery,
  opts: SearchAccountOptions,
): Promise<SearchResponse> {
  const body: SearchRequest = {
    account_id: accountId,
    terms: query.terms,
    ...query.filters,
    time_zone_offset: opts.timeZoneOffset,
    ...(opts.olderThan ? { older_than: opts.olderThan } : {}),
  };
  return api.post<SearchResponse>('/api/mm/search', body, { skipAuthRedirect: true });
}

/** Seconds east of UTC on the day the search is about, at local noon: a summer
 *  day searched in winter gets the summer offset. */
export function timeZoneOffsetFor(
  filters: Pick<SearchFilters, 'dateFrom' | 'dateTo'>,
  now: Date = new Date(),
): number {
  const day = filters.dateFrom ?? filters.dateTo;
  const [y, m, d] = day
    ? day.split('-').map(Number)
    : [now.getFullYear(), now.getMonth() + 1, now.getDate()];
  return 0 - Math.round(new Date(y, m - 1, d, 12).getTimezoneOffset() * 60);
}
