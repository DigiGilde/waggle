/**
 * Vue-Query hooks for the new-message composer lookups: the channel/conversation
 * targets the user can post to, and a people search to start a new DM. Both are
 * account-scoped (multi-server) and return the whitelist-only `Target` shape.
 */
import { type MaybeRefOrGetter, computed, toValue } from 'vue';

import { useQuery } from '@tanstack/vue-query';

import type {
  ChannelCandidate,
  MentionCandidate,
  MentionCandidatesResponse,
  Target,
  TargetList,
} from '../types/api';
import { api, retryUnlessRefused } from './client';
import { usePerAccount, type PerAccountState } from './perAccount';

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

/** A channel or conversation that can be opened, plus the account it is on. */
export type AccountTarget = Target & {
  channel_id: string;
  accountId: string;
  accountLabel: string;
};

export interface AllTargetsState extends PerAccountState {
  /** Merged across accounts, most recently viewed first. */
  items: AccountTarget[];
  accounts: { id: string; label: string }[];
  /** At least one account has data while another is still loading. */
  isPartial: boolean;
  pendingAccountIds: string[];
}

function byRecency(a: AccountTarget, b: AccountTarget): number {
  return (
    b.last_viewed_at - a.last_viewed_at ||
    b.last_post_at - a.last_post_at ||
    a.display_name.localeCompare(b.display_name, 'nl')
  );
}

/** Channels + existing conversations of every connected server. Shares its
 *  cache entries with `useTargets`. */
export function useAllTargets() {
  const all = usePerAccount(
    (accountId) => ({
      queryKey: mmComposeQk.targets(accountId),
      // A dead Mattermost token answers 401 too. That is this page's to
      // report, not a Waggle session that ended.
      queryFn: () =>
        api.get<TargetList>(`/api/mm/targets?account_id=${encodeURIComponent(accountId)}`, {
          skipAuthRedirect: true,
        }),
      staleTime: 30_000,
      // Back from a channel, however long it was read: a list that has to
      // load first is not long enough yet to scroll back to its place.
      gcTime: Infinity,
      retry: retryUnlessRefused,
    }),
    (data, account) =>
      data.items.flatMap((t): AccountTarget[] =>
        t.channel_id
          ? [{ ...t, channel_id: t.channel_id, accountId: account.id, accountLabel: account.label }]
          : [],
      ),
  );

  return computed<AllTargetsState>(() => ({
    ...all.value,
    items: [...all.value.items].sort(byRecency),
    isPartial: all.value.hasAnswer && all.value.pendingAccountIds.length > 0,
  }));
}

/**
 * Shared plumbing for the new-message composer's mention/channel candidates
 * (no saved card to scope on, so it resolves by account + channel). POST: the
 * typed prefix must not land in access-logged request lines.
 */
function fetchCandidates(
  accountId: string,
  channelId: string | null,
  q: string,
  kind: 'user' | 'channel',
): Promise<MentionCandidatesResponse> {
  return api.post<MentionCandidatesResponse>(
    '/api/mm/mention-candidates',
    { account_id: accountId, channel_id: channelId ?? undefined, q, kind },
    { skipAuthRedirect: true },
  );
}

/**
 * @-mention candidates for a chosen target channel. A plain fetch (not a
 * hook) so the MentionSuggest editor extension can call it.
 */
export async function fetchChannelMentionCandidates(
  accountId: string,
  channelId: string,
  q: string,
): Promise<MentionCandidate[]> {
  const res = await fetchCandidates(accountId, channelId, q, 'user');
  return res.users;
}

/**
 * ~channel candidates. `channelId` is `null` when no target is chosen yet
 * (the new-message composer's ~ works without one; @ does not).
 */
export async function fetchChannelCandidates(
  accountId: string,
  channelId: string | null,
  q: string,
): Promise<ChannelCandidate[]> {
  const res = await fetchCandidates(accountId, channelId, q, 'channel');
  return res.channels;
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
