/**
 * "Verwijderen" for a failed or cancelled message the user has seen and lets
 * go: the row is removed, so it stops counting as unsent everywhere.
 */
import { useDismissScheduled } from '../api/outgoingPosts';
import { toastBus } from '../components/toast';
import type { ScheduledPost } from '../types/api';

export function useDismissStoppedPost() {
  const mutation = useDismissScheduled();

  function dismiss(post: ScheduledPost): void {
    mutation.mutate(post.id, {
      onSuccess: () => {
        toastBus.add({ message: 'Het bericht is verwijderd.', variant: 'success', durationMs: 4000 });
      },
      onError: (err) => {
        toastBus.add({
          message: err.message || 'Verwijderen is mislukt. Probeer het opnieuw.',
          variant: 'error',
          durationMs: 8000,
        });
      },
    });
  }

  return { dismiss };
}
