import { type MaybeRefOrGetter, computed, toValue } from 'vue';

import { useQueries, type QueryObserverResult } from '@tanstack/vue-query';

import type { Target, TargetList } from '../types/api';
import { api, retryUnlessRefused } from './client';
import { mmComposeQk } from './mmCompose';

const MIN_QUERY = 2;
const MAX_QUERY = 64;

export interface FoundPerson {
  accountId: string;
  accountLabel: string;
  target: Target & { mm_user_id: string };
}

/** The name as the endpoint accepts it: any other character is a 400. */
export function personQuery(typed: string): string {
  const clean = typed
    .normalize('NFC')
    .replace(/[^\p{L}\p{N}_.\-+@ ]+/gu, ' ')
    .replace(/ {2,}/g, ' ')
    .trim();
  return [...clean].slice(0, MAX_QUERY).join('').trim();
}

export function isPersonQuery(typed: string): boolean {
  return [...personQuery(typed)].length >= MIN_QUERY;
}

/** People on every given server whose name matches. Shares its cache entries
 *  with `usePeopleSearch`. */
export function useSearchPeople(
  query: MaybeRefOrGetter<string>,
  accounts: MaybeRefOrGetter<{ id: string; label: string }[]>,
) {
  const term = computed(() => personQuery(toValue(query)));
  const asked = computed(() => (isPersonQuery(term.value) ? toValue(accounts) : []));

  return useQueries({
    queries: computed(() =>
      asked.value.map((a) => ({
        queryKey: mmComposeQk.people(a.id, term.value, ''),
        // POST: the searched name must not land in access-logged request lines.
        queryFn: () =>
          api.post<TargetList>(
            '/api/mm/people',
            { account_id: a.id, q: term.value, team_ids: [] },
            { skipAuthRedirect: true },
          ),
        staleTime: 30_000,
        retry: retryUnlessRefused,
      })),
    ),
    combine: (results: QueryObserverResult<TargetList, Error>[]) => {
      const people: FoundPerson[] = [];
      const failedLabels: string[] = [];
      results.forEach((r, i) => {
        const account = asked.value[i];
        if (!account) return;
        if (r.isError) failedLabels.push(account.label);
        for (const t of r.data?.items ?? []) {
          if (!t.mm_user_id) continue;
          people.push({
            accountId: account.id,
            accountLabel: account.label,
            target: { ...t, mm_user_id: t.mm_user_id },
          });
        }
      });
      return { people, failedLabels, isLoading: results.some((r) => r.isLoading) };
    },
  });
}
