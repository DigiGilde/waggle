/**
 * Vue-Query hooks for the new-message composer lookups: the channel/conversation
 * targets the user can post to, and a people search to start a new DM. Both are
 * account-scoped (multi-server) and return the whitelist-only `Target` shape.
 */
import { type MaybeRefOrGetter, computed, toValue } from 'vue';

import { useQuery } from '@tanstack/vue-query';

import type { MentionCandidate, MentionCandidatesResponse, TargetList } from '../types/api';
import { api } from './client';

// The backend rejects a query shorter than this (min 2 chars).
const MIN_PEOPLE_QUERY = 2;

export const mmComposeQk = {
  targets: (accountId: string) => ['mm', 'targets', accountId] as const,
  people: (accountId: string, q: string, teamIds: string) =>
    ['mm', 'people', accountId, q, teamIds] as const,
};

/** Channels + existing conversations for the chosen server. Disabled until an
 * account is chosen. */
export function useTargets(accountId: MaybeRefOrGetter<string | null>) {
  const id = computed(() => toValue(accountId));
  return useQuery({
    queryKey: computed(() => mmComposeQk.targets(id.value ?? '')),
    enabled: computed(() => !!id.value),
    queryFn: () =>
      api.get<TargetList>(`/api/mm/targets?account_id=${encodeURIComponent(id.value ?? '')}`),
    staleTime: 30_000,
  });
}

/**
 * @-mention candidates for a chosen target channel. The new-message composer has
 * no saved card to scope on, so it resolves members by (account, channel). A
 * plain fetch (not a hook) so the MentionSuggest editor extension can call it.
 */
export async function fetchChannelMentionCandidates(
  accountId: string,
  channelId: string,
  q: string,
): Promise<MentionCandidate[]> {
  // POST: the typed prefix must not land in access-logged request lines.
  const res = await api.post<MentionCandidatesResponse>(
    '/api/mm/mention-candidates',
    { account_id: accountId, channel_id: channelId, q },
    { skipAuthRedirect: true },
  );
  return res.users;
}

/**
 * People search for starting a new DM. Reactive on account + `query`: the key
 * and enabled-flag track the (debounced) input, and the request only fires once
 * an account is chosen and the term is long enough for the backend to accept it.
 */
export function usePeopleSearch(
  accountId: MaybeRefOrGetter<string | null>,
  query: MaybeRefOrGetter<string>,
  teamIds?: MaybeRefOrGetter<string[]>,
) {
  const id = computed(() => toValue(accountId));
  const term = computed(() => toValue(query).trim());
  const tids = computed(() => (teamIds ? toValue(teamIds) : []).join(','));
  return useQuery({
    queryKey: computed(() => mmComposeQk.people(id.value ?? '', term.value, tids.value)),
    enabled: computed(() => !!id.value && term.value.length >= MIN_PEOPLE_QUERY),
    queryFn: () =>
      // POST: the searched name must not land in access-logged request lines.
      api.post<TargetList>('/api/mm/people', {
        account_id: id.value ?? '',
        q: term.value,
        team_ids: tids.value ? tids.value.split(',') : [],
      }),
    staleTime: 30_000,
  });
}
