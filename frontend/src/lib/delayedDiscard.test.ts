import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  DISCARD_UNDO_WINDOW_MS,
  cancelDelayedDiscard,
  discardKeyFor,
  scheduleDelayedDiscard,
  _resetDelayedDiscardForTests,
} from './delayedDiscard';
import { scheduleDelayedSend, _resetDelayedSendForTests } from './delayedSend';
import { isDraftDiscarding, _resetPendingDraftsForTests } from './pendingDrafts';
import { notificationBus, useNotificationList } from '../components/notifications';

function undoNotificationFor(key: string): (() => void) | undefined {
  return useNotificationList().value.find((t) => t.id === `discard-${key}`)?.onAction;
}

describe('delayedDiscard', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    _resetDelayedDiscardForTests();
    _resetPendingDraftsForTests();
    notificationBus.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('keys card drafts by card and new-message drafts by draft id', () => {
    expect(discardKeyFor({ id: 'd1', card_id: 'c1' })).toBe('card:c1');
    expect(discardKeyFor({ id: 'd1', card_id: null })).toBe('nm:d1');
    // The Postvak composer keys the same concept by its thread.
    expect(discardKeyFor({ id: 'd1', card_id: null, account_id: 'a1', root_id: 'r1' })).toBe(
      'postvak:a1:r1',
    );
  });

  it('fires the delete only after the window, and marks the draft meanwhile', async () => {
    const fire = vi.fn().mockResolvedValue(undefined);
    scheduleDelayedDiscard({ key: 'card:c1', fire });

    expect(isDraftDiscarding('card:c1')).toBe(true);
    expect(fire).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(DISCARD_UNDO_WINDOW_MS);

    expect(fire).toHaveBeenCalledTimes(1);
    expect(isDraftDiscarding('card:c1')).toBe(false);
  });

  it('undo from the notification cancels the delete and unmarks the draft', () => {
    const fire = vi.fn().mockResolvedValue(undefined);
    const onUndo = vi.fn();
    scheduleDelayedDiscard({ key: 'card:c1', fire, onUndo });

    undoNotificationFor('card:c1')?.();
    vi.advanceTimersByTime(DISCARD_UNDO_WINDOW_MS * 2);

    expect(fire).not.toHaveBeenCalled();
    expect(onUndo).toHaveBeenCalledTimes(1);
    expect(isDraftDiscarding('card:c1')).toBe(false);
  });

  it('takes its notification with it when cancelled, rather than leaving a dead undo button', () => {
    const fire = vi.fn().mockResolvedValue(undefined);
    scheduleDelayedDiscard({ key: 'card:c1', fire });
    expect(undoNotificationFor('card:c1')).toBeDefined();

    cancelDelayedDiscard('card:c1');

    // Otherwise it keeps claiming "Concept weggegooid" while the user types on,
    // with an Ongedaan maken button that no longer does anything.
    expect(undoNotificationFor('card:c1')).toBeUndefined();
  });

  it('does not stack two notifications under one id when the same concept is discarded twice', () => {
    const fire = vi.fn().mockResolvedValue(undefined);
    scheduleDelayedDiscard({ key: 'card:c1', fire });
    scheduleDelayedDiscard({ key: 'card:c1', fire });

    expect(useNotificationList().value.filter((t) => t.id === 'discard-card:c1')).toHaveLength(1);
  });

  it('cancelDelayedDiscard stops a pending delete', () => {
    const fire = vi.fn().mockResolvedValue(undefined);
    scheduleDelayedDiscard({ key: 'nm:d1', fire });

    expect(cancelDelayedDiscard('nm:d1')).toBe(true);
    vi.advanceTimersByTime(DISCARD_UNDO_WINDOW_MS * 2);

    expect(fire).not.toHaveBeenCalled();
    expect(isDraftDiscarding('nm:d1')).toBe(false);
    // Nothing pending any more, so a second cancel is a no-op.
    expect(cancelDelayedDiscard('nm:d1')).toBe(false);
  });

  it('brings the row back when the delete itself fails', async () => {
    const fire = vi.fn().mockRejectedValue(new Error('offline'));
    const onError = vi.fn();
    scheduleDelayedDiscard({ key: 'card:c1', fire, onError });

    await vi.advanceTimersByTimeAsync(DISCARD_UNDO_WINDOW_MS);

    expect(onError).toHaveBeenCalledTimes(1);
    expect(isDraftDiscarding('card:c1')).toBe(false);
  });

  it('does not warn on tab close - a lost discard leaves the concept alone', () => {
    const add = vi.spyOn(window, 'addEventListener');
    const fire = vi.fn().mockResolvedValue(undefined);

    scheduleDelayedDiscard({ key: 'card:c1', fire });
    expect(add).not.toHaveBeenCalledWith('beforeunload', expect.anything());

    // Prove the assertion above can fail: the send runner, which does guard
    // unload, registers the very handler we just showed is absent.
    scheduleDelayedSend({ key: 'c1', message: 'x', fire, onCancel: vi.fn(), onError: vi.fn() });
    expect(add).toHaveBeenCalledWith('beforeunload', expect.anything());

    _resetDelayedSendForTests();
    add.mockRestore();
  });
});
