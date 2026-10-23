// Module-level pub/sub: addNotification() is also called from non-component code
// (e.g. mutation onError handlers), where a composable context would be
// unreachable. Module-level reactive state shared across all call sites.
//
// Each notification is an nldd-notification made here, not through a template: the
// element moves itself into NLDD's shared region (and into an open modal), and
// Vue cannot insert a keyed sibling against an anchor that has moved away.

import { readonly, ref } from 'vue';

export type NotificationVariant = 'neutral' | 'accent' | 'success' | 'warning' | 'critical';

export interface NotificationSpec {
  id: string;
  message: string;
  variant?: NotificationVariant;
  actionLabel?: string;
  onAction?: () => void;
  /** No clock of its own: it stays until the caller removes it, and a later
   *  add under the same id rewrites it in place instead of arriving again.
   *  For a message that is replaced in quick succession, where a fresh
   *  arrival each time would be restless. */
  sticky?: boolean;
}

export const NOTIFICATION_DURATION_MS = 5_000;

let nextId = 0;
function genId(): string {
  nextId += 1;
  return `notification-${nextId}-${Date.now()}`;
}

// What is on screen, for callers that need to know a notification went away.
const notifications = ref<NotificationSpec[]>([]);
/** `generation` changes with every add, so a handler can tell whether the
 *  notification it belongs to is still the one on screen. */
const entries = new Map<string, { el: HTMLElement; generation: number }>();
let generations = 0;

function isCurrent(id: string, generation: number): boolean {
  return entries.get(id)?.generation === generation;
}

/** Text, variant and action: what an in-place update rewrites. */
function render(el: HTMLElement, notification: NotificationSpec, generation: number): void {
  el.setAttribute('text', notification.message);
  if (notification.variant) el.setAttribute('variant', notification.variant);
  else el.removeAttribute('variant');
  el.querySelectorAll(':scope > [slot="actions"]').forEach((b) => b.remove());
  if (notification.actionLabel && notification.onAction) {
    const button = document.createElement('nldd-button');
    button.slot = 'actions';
    button.setAttribute('appearance', 'secondary');
    button.setAttribute('size', 'sm');
    button.setAttribute('text', notification.actionLabel);
    button.addEventListener('click', () => {
      notification.onAction?.();
      // The action may have put a new notification under this id; that one stays.
      if (isCurrent(notification.id, generation)) removeNotificationImpl(notification.id);
    });
    el.append(button);
  }
}

function addNotificationImpl(spec: Omit<NotificationSpec, 'id'> & { id?: string }): string {
  const id = spec.id ?? genId();
  const notification: NotificationSpec = { ...spec, id };
  const generation = ++generations;
  const existing = entries.get(id);
  const previous = notifications.value.find((t) => t.id === id);
  // The list keeps the id throughout, so a watcher does not read a
  // replacement as a dismissal.
  notifications.value = [notification, ...notifications.value.filter((t) => t.id !== id)];

  if (existing && previous?.sticky && notification.sticky) {
    existing.generation = generation;
    render(existing.el, notification, generation);
    return id;
  }

  // Otherwise a new notification, with a fresh clock.
  existing?.el.remove();
  const el = document.createElement('nldd-notification');
  el.setAttribute('duration', notification.sticky ? '0' : String(NOTIFICATION_DURATION_MS));
  render(el, notification, generation);
  el.addEventListener('dismiss', () => {
    if (entries.get(id)?.el === el) removeNotificationImpl(id);
  });
  entries.set(id, { el, generation });
  // The region puts each arrival in front of the deck.
  document.body.append(el);
  return id;
}

function removeNotificationImpl(id: string) {
  entries.get(id)?.el.remove();
  entries.delete(id);
  notifications.value = notifications.value.filter((t) => t.id !== id);
}

function clearNotificationsImpl() {
  for (const { el } of entries.values()) el.remove();
  entries.clear();
  notifications.value = [];
}

export function useNotificationList() {
  return readonly(notifications);
}

export function useNotifications() {
  return {
    addNotification: (spec: Omit<NotificationSpec, 'id'> & { id?: string }) => addNotificationImpl(spec),
    removeNotification: (id: string) => removeNotificationImpl(id),
    clearNotifications: () => clearNotificationsImpl(),
  };
}

export const notificationBus = {
  add: addNotificationImpl,
  remove: removeNotificationImpl,
  clear: clearNotificationsImpl,
};

export function _resetNotificationsForTests() {
  clearNotificationsImpl();
}
