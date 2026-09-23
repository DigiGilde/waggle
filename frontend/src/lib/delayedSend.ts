// "Undo send" helper: hold the actual MM POST for SEND_UNDO_WINDOW_MS so the
// user can retract a misclick. The timer lives client-side - if the user closes
// the tab during the window the send is lost, so this runner guards unload.

import { TOAST_DURATION_MS } from '../components/toast';

import { createDelayedRunner, type DelayedActionArgs } from './delayedAction';

export const SEND_UNDO_WINDOW_MS = TOAST_DURATION_MS;

const runner = createDelayedRunner({
  windowMs: SEND_UNDO_WINDOW_MS,
  toastIdPrefix: 'send',
  guardUnload: true,
});

export function scheduleDelayedSend(args: DelayedActionArgs): void {
  runner.schedule(args);
}

export function cancelDelayedSend(key: string): boolean {
  return runner.cancel(key);
}

export function _resetDelayedSendForTests(): void {
  runner.reset();
}
