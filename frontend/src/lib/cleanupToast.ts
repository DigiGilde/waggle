// The frontend timer only drives the toast UI; the backend's
// cleanup_scheduled_at is the canonical timer. A few ms of drift either way is
// fine - "Ongedaan maken" simply returns 410 once the backend tick has fired.

import { ApiError } from '../api/client';
import { toastBus } from '../components/toast';
import { showStatusToast, STATUS_UNDO_WINDOW_MS } from './statusToast';
import type { Card } from '../types/api';

export const CLEANUP_UNDO_WINDOW_MS = STATUS_UNDO_WINDOW_MS;

interface ScheduleArgs {
  card: Card;
  message: string;
  cancel: (id: string) => Promise<unknown>;
}

export function scheduleCleanupToast({ card, message, cancel }: ScheduleArgs): void {
  if (card.source !== 'mattermost') return;
  showStatusToast({
    message,
    undo: () => {
      cancel(card.id).catch((err) => {
        // 410 = window expired between toast-render and click. Surface a
        // short follow-up toast so the user understands why nothing changed.
        if (err instanceof ApiError && err.status === 410) {
          toastBus.add({
            message: 'Te laat - opruimen al gestart',
            durationMs: 3_000,
          });
        } else {
          toastBus.add({
            message: 'Ongedaan maken mislukt',
            durationMs: 4_000,
          });
        }
      });
    },
  });
}
