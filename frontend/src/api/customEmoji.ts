/**
 * The custom emoji of one Mattermost server, for the emoji picker and the `:`
 * typeahead: the whole list, filtered locally. A server with custom emoji
 * switched off answers an empty list.
 */
import { type MaybeRefOrGetter, computed, toValue } from 'vue';

import { useQuery } from '@tanstack/vue-query';

import type { CustomEmoji } from '../types/api';
import { api } from './client';

// The backend caches the list, so a refetch is cheap and a new emoji shows up soon.
const STALE_MS = 60_000;

/** Custom emoji names for `accountId`, or none while there is no account. */
export function useCustomEmoji(accountId: MaybeRefOrGetter<string | null | undefined>) {
  const id = computed(() => toValue(accountId) ?? '');
  return useQuery({
    queryKey: computed(() => ['mm', 'custom-emoji', id.value] as const),
    queryFn: async () => {
      const params = new URLSearchParams({ account_id: id.value });
      // A dead Mattermost token is a 401 too; that must not log you out of Waggle.
      const found = await api.get<CustomEmoji[]>(`/api/mm/emoji/custom?${params}`, {
        skipAuthRedirect: true,
      });
      return found.map((e) => e.name);
    },
    enabled: computed(() => !!id.value),
    staleTime: STALE_MS,
    retry: false,
  });
}
