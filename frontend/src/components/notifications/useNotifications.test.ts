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
    expect(el.getAttribute('variant')).toBe('neutral');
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

  it('rewrites the notification when its id is reused, keeping the id in the list', () => {
    const first = vi.fn();
    const second = vi.fn();
    notificationBus.add({ message: 'Mislukt', id: 'x', variant: 'critical', actionLabel: 'Ongedaan maken', onAction: first });
    const el = notifications()[0];
    notificationBus.add({ message: 'Naar leeslijst', id: 'x', actionLabel: 'Ongedaan maken', onAction: second });

    expect(notifications()).toEqual([el]);
    expect(el.getAttribute('text')).toBe('Naar leeslijst');
    expect(el.getAttribute('variant')).toBe('neutral');
    expect(useNotificationList().value.map((t) => t.id)).toEqual(['x']);
    const buttons = el.querySelectorAll('nldd-button[slot="actions"]');
    expect(buttons).toHaveLength(1);
    buttons[0].dispatchEvent(new Event('click'));
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
    expect(notifications()).toHaveLength(0);
  });

  it('drops the action when the reused id comes without one', () => {
    notificationBus.add({ message: 'a', id: 'x', actionLabel: 'Ongedaan maken', onAction: () => {} });
    notificationBus.add({ message: 'b', id: 'x' });
    expect(notifications()[0].querySelector('nldd-button')).toBeNull();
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

  it('ignores a dismiss from a notification whose action raised the next one', () => {
    notificationBus.add({
      message: 'old',
      id: 'x',
      actionLabel: 'Ongedaan maken',
      onAction: () => notificationBus.add({ message: 'new', id: 'x' }),
    });
    const stale = notifications()[0];
    stale.querySelector('nldd-button')!.dispatchEvent(new Event('click'));
    stale.dispatchEvent(new CustomEvent('dismiss'));
    expect(notifications().map((el) => el.getAttribute('text'))).toEqual(['new']);
  });
});
