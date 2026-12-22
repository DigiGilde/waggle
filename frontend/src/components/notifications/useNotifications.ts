// Module-level pub/sub: addNotification() is also called from non-component code
// (e.g. mutation onError handlers), where a composable context would be
// unreachable. Module-level reactive state shared across all call sites.

import { NLDDNotification, type NotificationHandle, type NotificationVariant } from '@nldd/design-system/notification';
import { readonly, ref } from 'vue';

export type { NotificationVariant };

export interface NotificationSpec {
  id: string;
  message: string;
  variant?: NotificationVariant;
  actionLabel?: string;
  onAction?: () => void;
  /** No clock of its own: it stays until the caller removes it. */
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
const handles = new Map<string, NotificationHandle>();

function addNotificationImpl(spec: Omit<NotificationSpec, 'id'> & { id?: string }): string {
  const id = spec.id ?? genId();
  const { onAction, actionLabel } = spec;
  // The list keeps the id throughout, so a watcher does not read a
  // replacement as a dismissal.
  notifications.value = [{ ...spec, id }, ...notifications.value.filter((t) => t.id !== id)];

  const options = {
    text: spec.message,
    // update() leaves an omitted field as it was, so every field is spelled out.
    variant: spec.variant ?? 'neutral',
    duration: spec.sticky ? 0 : NOTIFICATION_DURATION_MS,
    actions: actionLabel && onAction
      ? [{
          text: actionLabel,
          onClick: () => {
            // NLDD takes this element away after the click. Letting go of it
            // first gives a notification the action raises one of its own.
            handles.delete(id);
            onAction();
            if (!handles.has(id)) removeNotificationImpl(id);
          },
        }]
      : [],
  };

  const existing = handles.get(id);
  if (existing) {
    existing.update(options);
    return id;
  }
  const handle = NLDDNotification.show(options);
  handle.element.addEventListener('dismiss', () => {
    if (handles.get(id) === handle) removeNotificationImpl(id);
  });
  handles.set(id, handle);
  return id;
}

function removeNotificationImpl(id: string) {
  handles.get(id)?.dismiss();
  handles.delete(id);
  notifications.value = notifications.value.filter((t) => t.id !== id);
}

function clearNotificationsImpl() {
  for (const handle of handles.values()) handle.dismiss();
  handles.clear();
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
