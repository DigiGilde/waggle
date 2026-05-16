import type { Ref } from 'vue';
import { useQuery, type UseQueryReturnType } from '@tanstack/vue-query';

import type { MentionCandidate, MentionCandidatesResponse } from '../types/api';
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
      const res = await api.get<MentionCandidatesResponse>(
        `/api/mm/cards/${cardId}/mention-candidates?q=${encodeURIComponent(query.value)}`,
      );
      return res.users;
    },
    staleTime: 1_000,
    retry: false,
    placeholderData: (prev) => prev,
  });
}
