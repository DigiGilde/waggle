import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { _resetNotificationsForTests, notificationBus, useNotificationList } from '../components/notifications/useNotifications';
import { _resetDelayedSendForTests, scheduleDelayedSend } from './delayedSend';
import { _resetStatusNotificationForTests, showStatusNotification, STATUS_UNDO_WINDOW_MS, undoLatest } from './statusNotification';

describe('showStatusNotification / undoLatest', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    _resetNotificationsForTests();
    _resetStatusNotificationForTests();
    _resetDelayedSendForTests();
  });

  afterEach(() => {
    vi.useRealTimers();
    _resetNotificationsForTests();
    _resetStatusNotificationForTests();
    _resetDelayedSendForTests();
  });

  it('shows a single notification even when called twice, with the newer message', () => {
    showStatusNotification({ message: 'Voltooid', undo: vi.fn() });
    showStatusNotification({ message: 'Gelezen', undo: vi.fn() });

    const list = useNotificationList();
    expect(list.value).toHaveLength(1);
    expect(list.value[0].message).toBe('Gelezen');
  });

  it('names no key on its undo button: a hint there would sit on screen at rest', () => {
    showStatusNotification({ message: 'Voltooid', undo: vi.fn() });
    const button = document.querySelector('nldd-notification nldd-button[slot="actions"]');
    expect(button?.getAttribute('text')).toBe('Ongedaan maken');
    expect(button?.hasAttribute('shortcut')).toBe(false);
  });

  it('does not remove a send notification, and a send notification does not remove it', () => {
    showStatusNotification({ message: 'Voltooid', undo: vi.fn() });
    scheduleDelayedSend({
      key: 'card-1',
      message: 'Bericht verzonden',
      fire: vi.fn().mockResolvedValue(undefined),
      onCancel: vi.fn(),
      onError: vi.fn(),
    });

    const list = useNotificationList();
    expect(list.value).toHaveLength(2);
    expect(list.value.some((t) => t.message === 'Voltooid')).toBe(true);
    expect(list.value.some((t) => t.message === 'Bericht verzonden')).toBe(true);
  });

  it('a send notification does not remove a status notification, in the reverse order', () => {
    scheduleDelayedSend({
      key: 'card-1',
      message: 'Bericht verzonden',
      fire: vi.fn().mockResolvedValue(undefined),
      onCancel: vi.fn(),
      onError: vi.fn(),
    });
    showStatusNotification({ message: 'Voltooid', undo: vi.fn() });

    const list = useNotificationList();
    expect(list.value).toHaveLength(2);
    expect(list.value.some((t) => t.message === 'Voltooid')).toBe(true);
    expect(list.value.some((t) => t.message === 'Bericht verzonden')).toBe(true);
  });

  it('dismissing the notification by hand (close button) disarms the undo', () => {
    const undo = vi.fn();
    showStatusNotification({ message: 'Voltooid', undo });

    // Same path the notification's own close button takes: dismiss -> removeNotification(id).
    notificationBus.remove(useNotificationList().value[0].id);

    expect(undoLatest()).toBe(false);
    expect(undo).not.toHaveBeenCalled();
  });

  it('undoLatest runs the newest status notification\'s undo and dismisses it', () => {
    const undo = vi.fn();
    showStatusNotification({ message: 'Voltooid', undo });

    const result = undoLatest();

    expect(result).toBe(true);
    expect(undo).toHaveBeenCalledOnce();
    expect(useNotificationList().value).toHaveLength(0);
  });

  it('undoLatest returns false when no undoable notification is up', () => {
    expect(undoLatest()).toBe(false);
  });

  it('undoLatest returns false once the window has elapsed', () => {
    showStatusNotification({ message: 'Voltooid', undo: vi.fn() });
    vi.advanceTimersByTime(STATUS_UNDO_WINDOW_MS + 1);
    expect(undoLatest()).toBe(false);
  });

  it('the window is 5 seconds', () => {
    expect(STATUS_UNDO_WINDOW_MS).toBe(5_000);
  });
});
