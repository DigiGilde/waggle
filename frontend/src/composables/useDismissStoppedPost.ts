/**
 * "Niet verzenden" for a failed or cancelled message the user has seen and lets
 * go: the row is removed, so it stops counting as unsent everywhere.
 */
import { useDismissScheduled } from '../api/outgoingPosts';
import { notificationBus } from '../components/notifications';
import type { ScheduledPost } from '../types/api';

export function useDismissStoppedPost() {
  const mutation = useDismissScheduled();

  function dismiss(post: ScheduledPost): void {
    mutation.mutate(post.id, {
      onSuccess: () => {
        notificationBus.add({ message: 'Het bericht is verwijderd en wordt niet verzonden.', variant: 'success' });
      },
      onError: (err) => {
        notificationBus.add({
          message: err.message || 'Het bericht kon niet worden verwijderd. Probeer het opnieuw.',
          variant: 'critical',
        });
      },
    });
  }

  return { dismiss };
}
