/**
 * "Opnieuw verzenden" for a failed or cancelled message: the row itself goes
 * back in the queue, due now, unchanged. A stopped message must never be a dead
 * end, whatever else its kind offers to rework it first.
 */
import { useRetryScheduled } from '../api/outgoingPosts';
import { toastBus } from '../components/toast';
import type { ScheduledPost } from '../types/api';

export function useResendPost() {
  const retry = useRetryScheduled();

  function resend(post: ScheduledPost): void {
    retry.mutate(post.id, {
      onSuccess: () => {
        toastBus.add({
          message: 'Het bericht wordt opnieuw verzonden.',
          variant: 'success',
          durationMs: 6000,
        });
      },
      onError: (err) => {
        toastBus.add({
          message: err.message || 'Opnieuw verzenden is mislukt. Probeer het nog eens.',
          variant: 'error',
          durationMs: 8000,
        });
      },
    });
  }

  return { resend, isPending: retry.isPending };
}
