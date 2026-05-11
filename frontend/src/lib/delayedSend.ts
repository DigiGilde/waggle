// "Undo send" helper: hold the actual MM POST for SEND_UNDO_WINDOW_MS so the
// user can retract a misclick. Mirrors cleanupToast in shape but the timer
// lives client-side - if the user closes the tab during the window, the send
// is lost (beforeUnload prompts before that happens).

import { toastBus } from '../components/toast';

export const SEND_UNDO_WINDOW_MS = 10_000;

interface PendingSend {
  timeoutId: number;
}

const pending = new Map<string, PendingSend>();
let beforeUnloadHandler: ((e: BeforeUnloadEvent) => void) | null = null;

function ensureBeforeUnload() {
  if (beforeUnloadHandler) return;
  beforeUnloadHandler = (e: BeforeUnloadEvent) => {
    if (pending.size === 0) return;
    // Modern browsers ignore the returnValue string but still display their
    // own native confirm dialog when preventDefault + returnValue are set.
    e.preventDefault();
    e.returnValue = '';
  };
  window.addEventListener('beforeunload', beforeUnloadHandler);
}

function detachBeforeUnloadIfIdle() {
  if (pending.size > 0) return;
  if (!beforeUnloadHandler) return;
  window.removeEventListener('beforeunload', beforeUnloadHandler);
  beforeUnloadHandler = null;
}

interface ScheduleArgs {
  key: string;
  message: string;
  fire: () => Promise<unknown>;
  onCancel: () => void;
  onError: (err: unknown) => void;
}

export function scheduleDelayedSend({
  key,
  message,
  fire,
  onCancel,
  onError,
}: ScheduleArgs): void {
  // If the same key is already pending (rare; same composer rapid-firing),
  // cancel the previous one to avoid duplicate sends.
  cancelDelayedSend(key);

  const timeoutId = window.setTimeout(() => {
    pending.delete(key);
    detachBeforeUnloadIfIdle();
    fire().catch(onError);
  }, SEND_UNDO_WINDOW_MS);

  pending.set(key, { timeoutId });
  ensureBeforeUnload();

  toastBus.add({
    id: `send-${key}`,
    message,
    actionLabel: 'Ongedaan maken',
    durationMs: SEND_UNDO_WINDOW_MS,
    onAction: () => {
      const ok = cancelDelayedSend(key);
      if (ok) onCancel();
    },
  });
}

export function cancelDelayedSend(key: string): boolean {
  const entry = pending.get(key);
  if (!entry) return false;
  window.clearTimeout(entry.timeoutId);
  pending.delete(key);
  detachBeforeUnloadIfIdle();
  return true;
}

export function _resetDelayedSendForTests(): void {
  for (const { timeoutId } of pending.values()) window.clearTimeout(timeoutId);
  pending.clear();
  if (beforeUnloadHandler) {
    window.removeEventListener('beforeunload', beforeUnloadHandler);
    beforeUnloadHandler = null;
  }
}
