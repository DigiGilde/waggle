import { computed, type Ref } from 'vue';
import {
  useQuery,
  type QueryClient,
  type UseQueryReturnType,
} from '@tanstack/vue-query';

import type {
  Card,
  CardContent,
  MentionCandidate,
  MentionCandidatesResponse,
  ResolveMentionsResponse,
} from '../types/api';
import { readResolvedMentions, writeResolvedMentions } from '../lib/mentionCache';
import { extractMentionUsernames } from '../lib/mentions';
import { api } from './client';

/**
 * Channel-scoped @-mention candidates for a saved MM card. An empty query
 * (bare `@`) returns channel members so the composer can prefill recently-
 * mentioned colleagues; a non-empty query autocompletes. A short staleTime
 * de-dupes the typing burst that the 150ms composer debounce still lets
 * through.
 */
export function useMentionCandidates(
  cardId: string,
  query: Ref<string>,
): UseQueryReturnType<MentionCandidate[], Error> {
  return useQuery({
    queryKey: ['mention-candidates', cardId, query] as const,
    queryFn: async () => {
      // POST: the typed prefix must not land in access-logged request lines.
      const res = await api.post<MentionCandidatesResponse>(
        `/api/mm/cards/${cardId}/mention-candidates`,
        { q: query.value },
      );
      return res.users;
    },
    staleTime: 1_000,
    retry: false,
    placeholderData: (prev) => prev,
  });
}

type ResolvedUsers = ResolveMentionsResponse['users'];

// Shared by the hook + the list prefetch. Resolution is channel-scoped, so the
// result is channel-keyed/cached here (the single place results are persisted).
async function fetchResolved(
  accountId: string,
  channelId: string,
  sortedNames: string[],
): Promise<ResolvedUsers> {
  const res = await api.post<ResolveMentionsResponse>(
    '/api/mm/resolve-mentions',
    { account_id: accountId, channel_id: channelId, names: sortedNames },
    { skipAuthRedirect: true },
  );
  writeResolvedMentions(channelId, res.users);
  return res.users;
}

function resolveKey(channelId: string, sortedJoined: string) {
  return ['resolve-mentions', channelId, sortedJoined] as const;
}

/**
 * Channel-scoped resolution of `@username` tokens (only channel members
 * come back - privacy). Channel-keyed so every view of a channel shares the
 * cache; callers pass only the missing names. Disabled when none missing.
 */
export function useResolvedMentions(
  accountId: string,
  channelId: string,
  names: Ref<string[]>,
): UseQueryReturnType<ResolvedUsers, Error> {
  const sortedJoined = computed(() => [...names.value].sort().join(','));
  return useQuery({
    queryKey: ['resolve-mentions', channelId, sortedJoined] as const,
    queryFn: () => fetchResolved(accountId, channelId, sortedJoined.value.split(',')),
    enabled: computed(() => sortedJoined.value.length > 0),
    staleTime: 5 * 60_000,
    retry: false,
    placeholderData: (prev) => prev,
  });
}

/** Fire-and-forget prefetch so rows paint resolved; errors swallowed. */
export function prefetchResolvedMentions(
  qc: QueryClient,
  accountId: string,
  channelId: string,
  names: string[],
): void {
  const sorted = [...new Set(names)].sort();
  if (sorted.length === 0 || !channelId) return;
  void qc
    .prefetchQuery({
      queryKey: resolveKey(channelId, sorted.join(',')),
      queryFn: () => fetchResolved(accountId, channelId, sorted),
      staleTime: 5 * 60_000,
      retry: false,
    })
    .catch(() => undefined);
}

/**
 * Warm the cache for a card list: one request per distinct channel for its
 * still-uncached mentioned usernames. Fully-cached lists cost no requests.
 *
 * The @-tokens live in the message, which the card no longer carries, so this
 * runs off the content lookup and does nothing until that has landed.
 */
export function prefetchMentionsForCards(
  qc: QueryClient,
  cards: Card[],
  content: (cardId: string) => CardContent | undefined,
): void {
  const byChannel = new Map<string, { accountId: string; names: Set<string> }>();
  for (const c of cards) {
    if (c.source !== 'mattermost' || !c.account_id) continue;
    const channelId = c.source_data.channel_id;
    const message = content(c.id)?.message;
    if (!channelId || !message) continue;
    const names = extractMentionUsernames(message);
    if (names.length === 0) continue;
    let g = byChannel.get(channelId);
    if (!g) {
      g = { accountId: c.account_id, names: new Set<string>() };
      byChannel.set(channelId, g);
    }
    for (const n of names) g.names.add(n);
  }
  for (const [channelId, g] of byChannel) {
    const { missing } = readResolvedMentions(channelId, [...g.names]);
    if (missing.length > 0) {
      prefetchResolvedMentions(qc, g.accountId, channelId, missing);
    }
  }
}
