import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { _resetToastsForTests, toastBus, useToastList } from '../components/toast/useToast';
import { _resetDelayedSendForTests, scheduleDelayedSend } from './delayedSend';
import { _resetStatusToastForTests, showStatusToast, STATUS_UNDO_WINDOW_MS, undoLatest } from './statusToast';

describe('showStatusToast / undoLatest', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    _resetToastsForTests();
    _resetStatusToastForTests();
    _resetDelayedSendForTests();
  });

  afterEach(() => {
    vi.useRealTimers();
    _resetToastsForTests();
    _resetStatusToastForTests();
    _resetDelayedSendForTests();
  });

  it('shows a single toast even when called twice, with the newer message', () => {
    showStatusToast({ message: 'Voltooid', undo: vi.fn() });
    showStatusToast({ message: 'Gelezen', undo: vi.fn() });

    const list = useToastList();
    expect(list.value).toHaveLength(1);
    expect(list.value[0].message).toBe('Gelezen');
  });

  it('does not remove a send toast, and a send toast does not remove it', () => {
    showStatusToast({ message: 'Voltooid', undo: vi.fn() });
    scheduleDelayedSend({
      key: 'card-1',
      message: 'Bericht verzonden',
      fire: vi.fn().mockResolvedValue(undefined),
      onCancel: vi.fn(),
      onError: vi.fn(),
    });

    const list = useToastList();
    expect(list.value).toHaveLength(2);
    expect(list.value.some((t) => t.message === 'Voltooid')).toBe(true);
    expect(list.value.some((t) => t.message === 'Bericht verzonden')).toBe(true);
  });

  it('a send toast does not remove a status toast, in the reverse order', () => {
    scheduleDelayedSend({
      key: 'card-1',
      message: 'Bericht verzonden',
      fire: vi.fn().mockResolvedValue(undefined),
      onCancel: vi.fn(),
      onError: vi.fn(),
    });
    showStatusToast({ message: 'Voltooid', undo: vi.fn() });

    const list = useToastList();
    expect(list.value).toHaveLength(2);
    expect(list.value.some((t) => t.message === 'Voltooid')).toBe(true);
    expect(list.value.some((t) => t.message === 'Bericht verzonden')).toBe(true);
  });

  it('dismissing the toast by hand (close button) disarms the undo', () => {
    const undo = vi.fn();
    showStatusToast({ message: 'Voltooid', undo });

    // Same path Toast.vue's close button takes: onDismiss(id) -> removeToast(id).
    toastBus.remove(useToastList().value[0].id);

    expect(undoLatest()).toBe(false);
    expect(undo).not.toHaveBeenCalled();
  });

  it('undoLatest runs the newest status toast\'s undo and dismisses it', () => {
    const undo = vi.fn();
    showStatusToast({ message: 'Voltooid', undo });

    const result = undoLatest();

    expect(result).toBe(true);
    expect(undo).toHaveBeenCalledOnce();
    expect(useToastList().value).toHaveLength(0);
  });

  it('undoLatest returns false when no undoable toast is up', () => {
    expect(undoLatest()).toBe(false);
  });

  it('undoLatest returns false once the window has elapsed', () => {
    showStatusToast({ message: 'Voltooid', undo: vi.fn() });
    vi.advanceTimersByTime(STATUS_UNDO_WINDOW_MS + 1);
    expect(undoLatest()).toBe(false);
  });

  it('the window is 5 seconds', () => {
    expect(STATUS_UNDO_WINDOW_MS).toBe(5_000);
  });
});
