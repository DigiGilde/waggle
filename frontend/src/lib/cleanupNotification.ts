// The frontend timer only drives the notification UI; the backend's
// cleanup_scheduled_at is the canonical timer. A few ms of drift either way is
// fine - "Ongedaan maken" simply returns 410 once the backend tick has fired.

import { ApiError } from '../api/client';
import { notificationBus } from '../components/notifications';
import { showStatusNotification, STATUS_UNDO_WINDOW_MS } from './statusNotification';
import type { Card } from '../types/api';

export const CLEANUP_UNDO_WINDOW_MS = STATUS_UNDO_WINDOW_MS;

interface ScheduleArgs {
  card: Card;
  message: string;
  cancel: (id: string) => Promise<unknown>;
}

export function scheduleCleanupNotification({ card, message, cancel }: ScheduleArgs): void {
  if (card.source !== 'mattermost') return;
  showStatusNotification({
    message,
    undo: () => {
      cancel(card.id).catch((err) => {
        // 410 = window expired between notification-render and click. Surface a
        // short follow-up notification so the user understands why nothing changed.
        if (err instanceof ApiError && err.status === 410) {
          notificationBus.add({
            message: 'Te laat - opruimen al gestart',
          });
        } else {
          notificationBus.add({
            message: 'Ongedaan maken mislukt',
          });
        }
      });
    },
  });
}
