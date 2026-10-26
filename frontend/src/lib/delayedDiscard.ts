/**
 * Throwing a concept away holds the DELETE for DISCARD_UNDO_WINDOW_MS.
 *
 * Deleting a draft reaps its attachment files from disk server-side
 * (_delete_orphan_refs), so an undo that put the row back afterwards could not
 * bring the files with it. Delaying the request instead means an undo has
 * nothing to restore.
 */
import { NOTIFICATION_DURATION_MS } from '../components/notifications';

import { createDelayedRunner } from './delayedAction';
import { markDraftDiscarding, unmarkDraftDiscarding } from './pendingDrafts';

export const DISCARD_UNDO_WINDOW_MS = NOTIFICATION_DURATION_MS;

/** A Postvak reply is keyed by its thread: the Postvak shows one concept per
 *  thread, whichever message the composer was opened under. */
export function postvakReplyKey(accountId: string, rootId: string): string {
  return `postvak:${accountId}:${rootId}`;
}

/** One key space across surfaces, so the reply bar, the list row and the
 * composer all recognise the same pending discard. */
export function discardKeyFor(draft: {
  id: string;
  card_id: string | null;
  account_id?: string | null;
  root_id?: string | null;
}): string {
  if (draft.card_id) return `card:${draft.card_id}`;
  if (draft.root_id && draft.account_id) return postvakReplyKey(draft.account_id, draft.root_id);
  return `nm:${draft.id}`;
}

const runner = createDelayedRunner({
  windowMs: DISCARD_UNDO_WINDOW_MS,
  notificationIdPrefix: 'discard',
});

export interface DelayedDiscardArgs {
  key: string;
  fire: () => Promise<unknown>;
  onUndo?: () => void;
  onError?: (err: unknown) => void;
  /** No notification. For the reply composer, where emptying the editor cleans up the
   * concept: the user is mid-edit and did not ask for a message. Writing
   * content back cancels the timer, which is the undo. */
  silent?: boolean;
}

export function scheduleDelayedDiscard({
  key,
  fire,
  onUndo,
  onError,
  silent,
}: DelayedDiscardArgs): void {
  markDraftDiscarding(key);
  runner.schedule({
    key,
    silent,
    message: 'Concept weggegooid',
    fire: async () => {
      try {
        await fire();
      } finally {
        unmarkDraftDiscarding(key);
      }
    },
    onCancel: () => {
      unmarkDraftDiscarding(key);
      onUndo?.();
    },
    onError: (err) => onError?.(err),
  });
}

/** Take the discard back from somewhere other than the notification - typing in the
 * composer again, for one. */
export function cancelDelayedDiscard(key: string): boolean {
  const cancelled = runner.cancel(key);
  if (cancelled) unmarkDraftDiscarding(key);
  return cancelled;
}

export function _resetDelayedDiscardForTests(): void {
  runner.reset();
}
