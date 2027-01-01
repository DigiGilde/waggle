// "Undo send" helper: hold the actual MM POST for SEND_UNDO_WINDOW_MS so the
// user can retract a misclick. The timer lives client-side - if the user closes
// the tab during the window the send is lost, so this runner guards unload.

import { reactive } from 'vue';

import { NOTIFICATION_DURATION_MS } from '../components/notifications';

import { createDelayedRunner, type DelayedActionArgs } from './delayedAction';

export const SEND_UNDO_WINDOW_MS = NOTIFICATION_DURATION_MS;

const runner = createDelayedRunner({
  windowMs: SEND_UNDO_WINDOW_MS,
  notificationIdPrefix: 'send',
  guardUnload: true,
});

// From the click until the request settles: longer than the runner's own
// pending entry, which ends when the request starts. The token keeps a send
// that settles late from ending a newer one under the same key.
const busy = reactive(new Map<string, number>());
let nextToken = 0;

function settle(key: string, token: number): void {
  if (busy.get(key) === token) busy.delete(key);
}

export function scheduleDelayedSend(args: DelayedActionArgs): void {
  nextToken += 1;
  const token = nextToken;
  busy.set(args.key, token);
  runner.schedule({
    ...args,
    fire: () => args.fire().finally(() => settle(args.key, token)),
    onCancel: () => {
      settle(args.key, token);
      args.onCancel();
    },
  });
}

export function cancelDelayedSend(key: string): boolean {
  const cancelled = runner.cancel(key);
  if (cancelled) busy.delete(key);
  return cancelled;
}

/** Reactive: a send for this key waits out its undo window or is being posted. */
export function isSendBusy(key: string): boolean {
  return busy.has(key);
}

export function _resetDelayedSendForTests(): void {
  runner.reset();
  busy.clear();
}
