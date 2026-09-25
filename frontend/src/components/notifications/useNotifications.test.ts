import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { _resetNotificationsForTests, NOTIFICATION_DURATION_MS, notificationBus, useNotificationList } from './useNotifications';

const notifications = () => Array.from(document.body.querySelectorAll('nldd-notification'));

describe('notificationBus', () => {
  beforeEach(() => _resetNotificationsForTests());
  afterEach(() => _resetNotificationsForTests());

  it('raises an nldd-notification with the fixed duration', () => {
    notificationBus.add({ message: 'Hello' });
    const [el] = notifications();
    expect(el.getAttribute('text')).toBe('Hello');
    expect(el.getAttribute('duration')).toBe(String(NOTIFICATION_DURATION_MS));
    expect(el.hasAttribute('variant')).toBe(false);
  });

  it('passes the variant through', () => {
    notificationBus.add({ message: 'Mislukt', variant: 'critical' });
    expect(notifications()[0].getAttribute('variant')).toBe('critical');
  });

  it('adds in call order, so the newest ends up in front of the deck', () => {
    notificationBus.add({ message: 'oldest', id: 'a' });
    notificationBus.add({ message: 'middle', id: 'b' });
    notificationBus.add({ message: 'newest', id: 'c' });
    expect(notifications().map((el) => el.getAttribute('text'))).toEqual(['oldest', 'middle', 'newest']);
  });

  it('takes the element down when the notification is removed', () => {
    const id = notificationBus.add({ message: 'gone-soon' });
    notificationBus.remove(id);
    expect(notifications()).toHaveLength(0);
    expect(useNotificationList().value).toHaveLength(0);
  });

  it('clear takes every notification down', () => {
    notificationBus.add({ message: 'a' });
    notificationBus.add({ message: 'b' });
    notificationBus.clear();
    expect(notifications()).toHaveLength(0);
  });

  it('drops the notification from the list when the element dismisses itself', () => {
    notificationBus.add({ message: 'x' });
    notifications()[0].dispatchEvent(new CustomEvent('dismiss'));
    expect(useNotificationList().value).toHaveLength(0);
    expect(notifications()).toHaveLength(0);
  });

  it('raises a new element when a notification reuses its id, keeping the id in the list', () => {
    notificationBus.add({ message: 'Naar doe nu', id: 'status-undo' });
    const first = notifications()[0];
    notificationBus.add({ message: 'Naar leeslijst', id: 'status-undo' });

    const all = notifications();
    expect(all).toHaveLength(1);
    expect(all[0]).not.toBe(first);
    expect(all[0].getAttribute('text')).toBe('Naar leeslijst');
    expect(useNotificationList().value.map((t) => t.id)).toEqual(['status-undo']);
  });

  it('runs the action and removes the notification when its button is clicked', () => {
    const onAction = vi.fn();
    notificationBus.add({ message: 'Voltooid', actionLabel: 'Ongedaan maken', onAction });
    const button = notifications()[0].querySelector('nldd-button[slot="actions"]')!;
    expect(button.getAttribute('text')).toBe('Ongedaan maken');
    button.dispatchEvent(new Event('click'));
    expect(onAction).toHaveBeenCalledTimes(1);
    expect(notifications()).toHaveLength(0);
  });

  it('leaves a notification the action raised under the same id on screen', () => {
    notificationBus.add({
      message: 'Voltooid',
      id: 'status-undo',
      actionLabel: 'Ongedaan maken',
      onAction: () => notificationBus.add({ message: 'Teruggezet', id: 'status-undo' }),
    });
    notifications()[0].querySelector('nldd-button')!.dispatchEvent(new Event('click'));
    expect(notifications().map((el) => el.getAttribute('text'))).toEqual(['Teruggezet']);
  });

  it('gives a sticky notification no clock of its own', () => {
    notificationBus.add({ message: 'Voltooid', id: 'status-undo', sticky: true });
    expect(notifications()[0].getAttribute('duration')).toBe('0');
  });

  it('rewrites a sticky notification in place instead of raising a new one', () => {
    const first = vi.fn();
    const second = vi.fn();
    notificationBus.add({ message: 'Voltooid', id: 'status-undo', sticky: true, actionLabel: 'Ongedaan maken', onAction: first });
    const el = notifications()[0];
    notificationBus.add({ message: 'Naar leeslijst', id: 'status-undo', sticky: true, actionLabel: 'Ongedaan maken', onAction: second });

    expect(notifications()).toEqual([el]);
    expect(el.getAttribute('text')).toBe('Naar leeslijst');
    const buttons = el.querySelectorAll('nldd-button[slot="actions"]');
    expect(buttons).toHaveLength(1);
    buttons[0].dispatchEvent(new Event('click'));
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
    expect(notifications()).toHaveLength(0);
  });

  it('keeps a sticky notification its action rewrote in place', () => {
    notificationBus.add({
      message: 'Voltooid',
      id: 'status-undo',
      sticky: true,
      actionLabel: 'Ongedaan maken',
      onAction: () => notificationBus.add({ message: 'Teruggezet', id: 'status-undo', sticky: true }),
    });
    notifications()[0].querySelector('nldd-button')!.dispatchEvent(new Event('click'));
    expect(notifications().map((el) => el.getAttribute('text'))).toEqual(['Teruggezet']);
  });

  it('ignores a dismiss from a notification that was already replaced', () => {
    notificationBus.add({ message: 'old', id: 'x' });
    const stale = notifications()[0];
    notificationBus.add({ message: 'new', id: 'x' });
    stale.dispatchEvent(new CustomEvent('dismiss'));
    expect(notifications().map((el) => el.getAttribute('text'))).toEqual(['new']);
  });
});
