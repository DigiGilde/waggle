// One status notification at a time: a fixed notification id makes a new call replace the
// one on screen instead of stacking a column during quick triage. The send
// notification (delayedSend.ts) has its own id prefix, so it is never displaced.

import { watch } from 'vue';

import { NOTIFICATION_DURATION_MS, notificationBus, useNotificationList } from '../components/notifications';

export const STATUS_UNDO_WINDOW_MS = NOTIFICATION_DURATION_MS;

const STATUS_NOTIFICATION_ID = 'status-undo';

interface ShowStatusNotificationArgs {
  message: string;
  undo: () => void;
}

let latestUndo: (() => void) | null = null;
let expireTimer: ReturnType<typeof window.setTimeout> | undefined;

function clearLatest(): void {
  latestUndo = null;
  if (expireTimer !== undefined) {
    window.clearTimeout(expireTimer);
    expireTimer = undefined;
  }
}

// The notification can disappear without going through this module (close button,
// any removeNotification caller). Watching the notification list - where every dismissal
// path funnels through - keeps `undoLatest()` from undoing a notification the user
// already dismissed. `flush: 'sync'` so the state clears in the same tick as
// the removal.
watch(
  useNotificationList(),
  (list) => {
    if (latestUndo && !list.some((t) => t.id === STATUS_NOTIFICATION_ID)) clearLatest();
  },
  { flush: 'sync' },
);

export function showStatusNotification({ message, undo }: ShowStatusNotificationArgs): void {
  clearLatest();
  latestUndo = undo;
  // Sticky, so quick triage rewrites one notification instead of sliding a new
  // one in each time; this timer is its only clock, restarted by every action.
  expireTimer = window.setTimeout(() => notificationBus.remove(STATUS_NOTIFICATION_ID), STATUS_UNDO_WINDOW_MS);
  notificationBus.add({
    id: STATUS_NOTIFICATION_ID,
    message,
    sticky: true,
    actionLabel: 'Ongedaan maken',
    onAction: () => {
      const fn = latestUndo;
      clearLatest();
      fn?.();
    },
  });
}

/** Runs the newest status notification's undo action. False when none is up, so the
 * "z" shortcut does not consume the key. */
export function undoLatest(): boolean {
  if (!latestUndo) return false;
  const undo = latestUndo;
  clearLatest();
  notificationBus.remove(STATUS_NOTIFICATION_ID);
  undo();
  return true;
}

export function _resetStatusNotificationForTests(): void {
  clearLatest();
  notificationBus.remove(STATUS_NOTIFICATION_ID);
}
