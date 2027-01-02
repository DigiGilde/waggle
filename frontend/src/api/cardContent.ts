import { computed, shallowReactive, type ComputedRef, type Ref } from 'vue';
import { useQuery } from '@tanstack/vue-query';

import type { CardContent, CardContentResponse } from '../types/api';
import { ONBOARDING_CARD_ID, buildOnboardingContent } from '../lib/onboardingCard';
import { api } from './client';

/** The endpoint's own cap (CardContentRequest.card_ids max_length). */
const CHUNK = 200;

/**
 * What a row, the page of a card or the search filter needs to render one card. Handed
 * down as a single value, the way `CardRowConfig` is: two props that must be
 * passed together are a pair that can be forgotten separately.
 */
export interface CardContentLookup {
  /** Content for a card, or undefined while it loads, on error, or when gone. */
  content: (cardId: string) => CardContent | undefined;
  /** The card's post no longer exists in Mattermost - render a tombstone. */
  isMissing: (cardId: string) => boolean;
  isLoading: boolean;
  isError: boolean;
  /** Offline: TanStack holds the fetch, so nothing is loading and nothing failed. */
  isPaused: boolean;
  refetch: () => void;
}

const STALE_MS = 30_000;

/**
 * Cards seen this session. Memory only, never persisted: content is exactly
 * what the backend stopped storing, and a localStorage copy would put it back
 * at rest.
 *
 * It is what makes a single-card query cheap: a page opens on a card the
 * list fetched a moment ago, so it paints from here and does not ask again.
 * `value: null` = the post is gone (tombstone), distinct from "not fetched".
 */
const seen = shallowReactive(new Map<string, { value: CardContent | null; at: number }>());

/** Test-only: the cache outlives a component, so a suite must reset it. */
export function _resetCardContentCache(): void {
  seen.clear();
}

/**
 * The cached answer for exactly these cards, or undefined when one of them was
 * never fetched. Seeds a new query as `initialData` with the time it was
 * fetched, which is what keeps the page's single-card query from asking again
 * for what the list behind it just loaded - while leaving it a normal query
 * that goes stale and refetches.
 */
function seenSnapshot(cardIds: string[]): { data: CardContentResponse; at: number } | undefined {
  if (cardIds.length === 0) return undefined;
  const items: Record<string, CardContent> = {};
  const missing: string[] = [];
  let oldest = Number.POSITIVE_INFINITY;
  for (const id of cardIds) {
    const entry = seen.get(id);
    if (!entry) return undefined;
    if (entry.value) items[id] = entry.value;
    else missing.push(id);
    oldest = Math.min(oldest, entry.at);
  }
  return { data: { items, missing }, at: oldest };
}

async function fetchContent(cardIds: string[]): Promise<CardContentResponse> {
  const chunks: string[][] = [];
  for (let i = 0; i < cardIds.length; i += CHUNK) chunks.push(cardIds.slice(i, i + CHUNK));
  const responses = await Promise.all(
    chunks.map((ids) => api.post<CardContentResponse>('/api/mm/cards/content', { card_ids: ids })),
  );
  const merged: Required<CardContentResponse> = { items: {}, missing: [] };
  for (const res of responses) {
    Object.assign(merged.items, res.items ?? {});
    merged.missing.push(...(res.missing ?? []));
  }
  const at = Date.now();
  for (const [id, item] of Object.entries(merged.items)) seen.set(id, { value: item, at });
  for (const id of merged.missing) seen.set(id, { value: null, at });
  return merged;
}

/**
 * Live Mattermost content for the cards a page has loaded, in one bulk query.
 * The card row itself carries only refs (post id, channel, permalink); the
 * message, author and attachments are fetched here and never stored.
 */
export function useCardsContent(cardIds: Ref<string[]>): ComputedRef<CardContentLookup> {
  // Sorted + deduped so two orderings of the same page share one cache entry.
  // The demo card has no post to fetch and would 422 the whole request (the
  // backend takes uuids), so it never goes in.
  const requestIds = computed(() =>
    [...new Set(cardIds.value)].filter((id) => id !== ONBOARDING_CARD_ID).sort(),
  );

  const query = useQuery(() => {
    const snapshot = seenSnapshot(requestIds.value);
    return {
      queryKey: ['card-content', requestIds.value] as const,
      queryFn: () => fetchContent(requestIds.value),
      enabled: requestIds.value.length > 0,
      staleTime: STALE_MS,
      initialData: snapshot?.data,
      initialDataUpdatedAt: snapshot?.at,
      // A one-off Mattermost hiccup is reported to the user with its own retry
      // button rather than silently retried three times.
      retry: false,
      placeholderData: (prev: CardContentResponse | undefined) => prev,
    };
  });

  const demoContent = computed(() => buildOnboardingContent(new Date()));

  return computed(() => {
    const data = query.data.value;
    return {
      content: (cardId: string): CardContent | undefined => {
        if (cardId === ONBOARDING_CARD_ID) return demoContent.value;
        return data?.items?.[cardId] ?? seen.get(cardId)?.value ?? undefined;
      },
      isMissing: (cardId: string): boolean => {
        if (cardId === ONBOARDING_CARD_ID) return false;
        if (data?.items?.[cardId]) return false;
        if (data?.missing?.includes(cardId)) return true;
        return seen.get(cardId)?.value === null;
      },
      isLoading: query.isLoading.value,
      isError: query.isError.value,
      isPaused: query.isPaused.value,
      refetch: () => {
        void query.refetch();
      },
    };
  });
}
