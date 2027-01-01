import { useQuery } from '@tanstack/vue-query';
import { computed, shallowRef, watch, type ComputedRef, type ShallowRef } from 'vue';

import { api, ApiError, retryUnlessRefused } from '../api/client';
import { qk, useCards, useReadingList } from '../api/hooks';
import { buildOnboardingCard, ONBOARDING_CARD_ID } from '../lib/onboardingCard';
import type { Card } from '../types/api';

interface OpenCard {
  card: Readonly<ShallowRef<Card | undefined>>;
  state: ComputedRef<'ready' | 'loading' | 'failed' | 'not-found'>;
  retry: () => void;
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/**
 * One card by its id, from the list that holds it. One that neither list holds
 * is fetched on its own: GET /api/cards caps the completed cards it returns, and
 * a link opens a message before the lists are there.
 */
export function useCard(id: string): OpenCard {
  // The id comes from the address bar, where a `../` in it would reach another endpoint.
  const canFetch = UUID.test(id);
  const lists = [useCards(), useReadingList()];
  const held = computed(() => (id === ONBOARDING_CARD_ID
    ? buildOnboardingCard(new Date())
    : lists.flatMap((list) => list.data.value?.items ?? []).find((c) => c.id === id)));
  const own = useQuery({
    queryKey: qk.card(id),
    queryFn: () => api.get<Card>(`/api/cards/${id}`),
    enabled: computed(() => canFetch && !held.value),
    retry: retryUnlessRefused,
  });

  const card = shallowRef<Card>();
  watch([held, own.data], ([inList, fetched]) => {
    // On its way from one list to the other it is in neither for a moment.
    card.value = inList ?? fetched ?? card.value;
  }, { immediate: true });

  const state = computed(() => {
    if (card.value) return 'ready';
    if (!canFetch) return 'not-found';
    if (!own.isError.value) return 'loading';
    const error = own.error.value;
    return error instanceof ApiError && error.status < 500 ? 'not-found' : 'failed';
  });
  return { card, state, retry: () => void own.refetch() };
}
