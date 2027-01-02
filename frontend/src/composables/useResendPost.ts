/**
 * "Opnieuw verzenden" for a failed or cancelled message: the row itself goes
 * back in the queue, due now, unchanged. A stopped message must never be a dead
 * end, whatever else its kind offers to rework it first.
 */
import { useRetryScheduled } from '../api/outgoingPosts';
import { notificationBus } from '../components/notifications';
import type { ScheduledPost } from '../types/api';

export function useResendPost() {
  const retry = useRetryScheduled();

  function resend(post: ScheduledPost): void {
    retry.mutate(post.id, {
      onSuccess: () => {
        notificationBus.add({
          message:
            post.cancellation_reason === 'thread_changed'
              ? 'Het bericht wordt nu verzonden.'
              : 'Het bericht wordt opnieuw verzonden.',
          variant: 'success',
        });
      },
      onError: (err) => {
        notificationBus.add({
          message: err.message || 'Opnieuw verzenden is mislukt. Probeer het nog eens.',
          variant: 'critical',
        });
      },
    });
  }

  return { resend, isPending: retry.isPending };
}
