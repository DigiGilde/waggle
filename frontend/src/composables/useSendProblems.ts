/**
 * Messages that did not go out and need the user: failed sends plus the ones
 * the system cancelled. Shares the ['outgoing', 'list', 'all'] query with the
 * Verzendproblemen section, so the app-wide status adds no extra polling.
 */
import { computed } from 'vue';

import { useScheduledPosts } from '../api/outgoingPosts';
import { selectProblemPosts } from '../components/cards/cardListConfig';

export function sendProblemsLabel(count: number): string {
  return count === 1
    ? '1 bericht is niet verzonden'
    : `${count} berichten zijn niet verzonden`;
}

export function useSendProblems() {
  const scheduled = useScheduledPosts('all');
  const count = computed(
    () => selectProblemPosts(scheduled.data.value?.items ?? [], 'all', new Map()).length,
  );
  return { count };
}
