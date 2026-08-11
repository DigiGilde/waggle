// One status toast at a time: a fixed toast id makes a new call replace the
// one on screen instead of stacking a column during quick triage. The send
// toast (delayedSend.ts) has its own id prefix, so it is never displaced.

import { watch } from 'vue';

import { toastBus, useToastList } from '../components/toast';

export const STATUS_UNDO_WINDOW_MS = 5_000;

const STATUS_TOAST_ID = 'status-undo';

interface ShowStatusToastArgs {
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

// The toast can disappear without going through this module (close button,
// any removeToast caller). Watching the toast list - where every dismissal
// path funnels through - keeps `undoLatest()` from undoing a toast the user
// already dismissed. `flush: 'sync'` so the state clears in the same tick as
// the removal.
watch(
  useToastList(),
  (list) => {
    if (latestUndo && !list.some((t) => t.id === STATUS_TOAST_ID)) clearLatest();
  },
  { flush: 'sync' },
);

export function showStatusToast({ message, undo }: ShowStatusToastArgs): void {
  clearLatest();
  latestUndo = undo;
  expireTimer = window.setTimeout(clearLatest, STATUS_UNDO_WINDOW_MS);
  toastBus.add({
    id: STATUS_TOAST_ID,
    message,
    actionLabel: 'Ongedaan maken',
    durationMs: STATUS_UNDO_WINDOW_MS,
    onAction: () => {
      const fn = latestUndo;
      clearLatest();
      fn?.();
    },
  });
}

/** Runs the newest status toast's undo action. False when none is up, so the
 * "z" shortcut does not consume the key. */
export function undoLatest(): boolean {
  if (!latestUndo) return false;
  const undo = latestUndo;
  clearLatest();
  toastBus.remove(STATUS_TOAST_ID);
  undo();
  return true;
}

export function _resetStatusToastForTests(): void {
  clearLatest();
  toastBus.remove(STATUS_TOAST_ID);
}
