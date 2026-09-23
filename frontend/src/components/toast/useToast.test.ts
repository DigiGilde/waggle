import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { _resetToastsForTests, TOAST_DURATION_MS, toastBus, useToastList } from './useToast';

const notifications = () => Array.from(document.body.querySelectorAll('nldd-notification'));

describe('toastBus', () => {
  beforeEach(() => _resetToastsForTests());
  afterEach(() => _resetToastsForTests());

  it('raises an nldd-notification with the fixed duration', () => {
    toastBus.add({ message: 'Hello' });
    const [el] = notifications();
    expect(el.getAttribute('text')).toBe('Hello');
    expect(el.getAttribute('duration')).toBe(String(TOAST_DURATION_MS));
    expect(el.hasAttribute('variant')).toBe(false);
  });

  it('passes the variant through', () => {
    toastBus.add({ message: 'Mislukt', variant: 'critical' });
    expect(notifications()[0].getAttribute('variant')).toBe('critical');
  });

  it('adds in call order, so the newest ends up in front of the deck', () => {
    toastBus.add({ message: 'oldest', id: 'a' });
    toastBus.add({ message: 'middle', id: 'b' });
    toastBus.add({ message: 'newest', id: 'c' });
    expect(notifications().map((el) => el.getAttribute('text'))).toEqual(['oldest', 'middle', 'newest']);
  });

  it('removes the notification when the toast is removed', () => {
    const id = toastBus.add({ message: 'gone-soon' });
    toastBus.remove(id);
    expect(notifications()).toHaveLength(0);
    expect(useToastList().value).toHaveLength(0);
  });

  it('clear takes every notification down', () => {
    toastBus.add({ message: 'a' });
    toastBus.add({ message: 'b' });
    toastBus.clear();
    expect(notifications()).toHaveLength(0);
  });

  it('removes the toast when the notification dismisses itself', () => {
    toastBus.add({ message: 'x' });
    notifications()[0].dispatchEvent(new CustomEvent('dismiss'));
    expect(useToastList().value).toHaveLength(0);
    expect(notifications()).toHaveLength(0);
  });

  it('replaces the notification when a toast reuses its id, keeping the id in the list', () => {
    toastBus.add({ message: 'Naar doe nu', id: 'status-undo' });
    const first = notifications()[0];
    toastBus.add({ message: 'Naar leeslijst', id: 'status-undo' });

    const all = notifications();
    expect(all).toHaveLength(1);
    expect(all[0]).not.toBe(first);
    expect(all[0].getAttribute('text')).toBe('Naar leeslijst');
    expect(useToastList().value.map((t) => t.id)).toEqual(['status-undo']);
  });

  it('runs the action and removes the toast when its button is clicked', () => {
    const onAction = vi.fn();
    toastBus.add({ message: 'Voltooid', actionLabel: 'Ongedaan maken', onAction });
    const button = notifications()[0].querySelector('nldd-button[slot="actions"]')!;
    expect(button.getAttribute('text')).toBe('Ongedaan maken');
    button.dispatchEvent(new Event('click'));
    expect(onAction).toHaveBeenCalledTimes(1);
    expect(notifications()).toHaveLength(0);
  });

  it('leaves a toast the action raised under the same id on screen', () => {
    toastBus.add({
      message: 'Voltooid',
      id: 'status-undo',
      actionLabel: 'Ongedaan maken',
      onAction: () => toastBus.add({ message: 'Teruggezet', id: 'status-undo' }),
    });
    notifications()[0].querySelector('nldd-button')!.dispatchEvent(new Event('click'));
    expect(notifications().map((el) => el.getAttribute('text'))).toEqual(['Teruggezet']);
  });

  it('gives a sticky toast no clock of its own', () => {
    toastBus.add({ message: 'Voltooid', id: 'status-undo', sticky: true });
    expect(notifications()[0].getAttribute('duration')).toBe('0');
  });

  it('rewrites a sticky toast in place instead of raising a new one', () => {
    const first = vi.fn();
    const second = vi.fn();
    toastBus.add({ message: 'Voltooid', id: 'status-undo', sticky: true, actionLabel: 'Ongedaan maken', onAction: first });
    const el = notifications()[0];
    toastBus.add({ message: 'Naar leeslijst', id: 'status-undo', sticky: true, actionLabel: 'Ongedaan maken', onAction: second });

    expect(notifications()).toEqual([el]);
    expect(el.getAttribute('text')).toBe('Naar leeslijst');
    const buttons = el.querySelectorAll('nldd-button[slot="actions"]');
    expect(buttons).toHaveLength(1);
    buttons[0].dispatchEvent(new Event('click'));
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
    expect(notifications()).toHaveLength(0);
  });

  it('keeps a sticky toast its action rewrote in place', () => {
    toastBus.add({
      message: 'Voltooid',
      id: 'status-undo',
      sticky: true,
      actionLabel: 'Ongedaan maken',
      onAction: () => toastBus.add({ message: 'Teruggezet', id: 'status-undo', sticky: true }),
    });
    notifications()[0].querySelector('nldd-button')!.dispatchEvent(new Event('click'));
    expect(notifications().map((el) => el.getAttribute('text'))).toEqual(['Teruggezet']);
  });

  it('ignores a dismiss from a notification that was already replaced', () => {
    toastBus.add({ message: 'old', id: 'x' });
    const stale = notifications()[0];
    toastBus.add({ message: 'new', id: 'x' });
    stale.dispatchEvent(new CustomEvent('dismiss'));
    expect(notifications().map((el) => el.getAttribute('text'))).toEqual(['new']);
  });
});
