/**
 * "Do it in N seconds unless the user takes it back" - the shared core behind
 * delayedSend and delayedDiscard.
 *
 * `guardUnload` is the one thing that differs per action: a send lost to a
 * closed tab is a lost message, while a discard lost the same way just leaves
 * the concept in place. Only the first deserves a browser warning.
 */
import { notificationBus } from '../components/notifications';

export interface DelayedActionArgs {
  key: string;
  message: string;
  fire: () => Promise<unknown>;
  onCancel: () => void;
  onError: (err: unknown) => void;
  /** Run the timer without announcing it. For an action the user did not ask
   * for by name, where a notification would interrupt what they are actually doing. */
  silent?: boolean;
}

export interface DelayedRunnerOptions {
  windowMs: number;
  /** Prefix for the notification id, so one action's notification cannot replace another's. */
  notificationIdPrefix: string;
  actionLabel?: string;
  guardUnload?: boolean;
}

export interface DelayedRunner {
  schedule: (args: DelayedActionArgs) => void;
  cancel: (key: string) => boolean;
  isPending: (key: string) => boolean;
  reset: () => void;
}

export function createDelayedRunner(options: DelayedRunnerOptions): DelayedRunner {
  const {
    windowMs,
    notificationIdPrefix,
    actionLabel = 'Ongedaan maken',
    guardUnload = false,
  } = options;

  const pending = new Map<string, { timeoutId: number }>();
  let beforeUnloadHandler: ((e: BeforeUnloadEvent) => void) | null = null;

  function ensureBeforeUnload(): void {
    if (!guardUnload || beforeUnloadHandler) return;
    beforeUnloadHandler = (e: BeforeUnloadEvent) => {
      if (pending.size === 0) return;
      // Modern browsers ignore the returnValue string but still display their
      // own native confirm dialog when preventDefault + returnValue are set.
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', beforeUnloadHandler);
  }

  function detachBeforeUnloadIfIdle(): void {
    if (pending.size > 0 || !beforeUnloadHandler) return;
    window.removeEventListener('beforeunload', beforeUnloadHandler);
    beforeUnloadHandler = null;
  }

  function cancel(key: string): boolean {
    const entry = pending.get(key);
    if (!entry) return false;
    window.clearTimeout(entry.timeoutId);
    pending.delete(key);
    detachBeforeUnloadIfIdle();
    // The notification outlives its own timer otherwise, still claiming the action
    // happened and offering an undo button that would now do nothing.
    notificationBus.remove(`${notificationIdPrefix}-${key}`);
    return true;
  }

  function schedule({ key, message, fire, onCancel, onError, silent }: DelayedActionArgs): void {
    // If the same key is already pending (rare; a surface rapid-firing), cancel
    // the previous one to avoid running it twice.
    cancel(key);

    const timeoutId = window.setTimeout(() => {
      pending.delete(key);
      detachBeforeUnloadIfIdle();
      notificationBus.remove(`${notificationIdPrefix}-${key}`);
      fire().catch(onError);
    }, windowMs);

    pending.set(key, { timeoutId });
    ensureBeforeUnload();

    if (silent) return;
    notificationBus.add({
      id: `${notificationIdPrefix}-${key}`,
      message,
      actionLabel,
      onAction: () => {
        if (cancel(key)) onCancel();
      },
    });
  }

  function reset(): void {
    for (const { timeoutId } of pending.values()) window.clearTimeout(timeoutId);
    pending.clear();
    if (beforeUnloadHandler) {
      window.removeEventListener('beforeunload', beforeUnloadHandler);
      beforeUnloadHandler = null;
    }
  }

  return { schedule, cancel, isPending: (key) => pending.has(key), reset };
}
