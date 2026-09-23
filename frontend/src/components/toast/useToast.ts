// Module-level pub/sub: addToast() is also called from non-component code
// (e.g. mutation onError handlers), where a composable context would be
// unreachable. Module-level reactive state shared across all call sites.
//
// Each toast is an nldd-notification made here, not through a template: the
// element moves itself into NLDD's shared region (and into an open modal), and
// Vue cannot insert a keyed sibling against an anchor that has moved away.

import { readonly, ref } from 'vue';

export type ToastVariant = 'neutral' | 'accent' | 'success' | 'warning' | 'critical';

export interface ToastSpec {
  id: string;
  message: string;
  variant?: ToastVariant;
  actionLabel?: string;
  onAction?: () => void;
  /** No clock of its own: it stays until the caller removes it, and a later
   *  add under the same id rewrites it in place instead of arriving again.
   *  For a message that is replaced in quick succession, where a fresh
   *  arrival each time would be restless. */
  sticky?: boolean;
}

export const TOAST_DURATION_MS = 5_000;

let nextId = 0;
function genId(): string {
  nextId += 1;
  return `toast-${nextId}-${Date.now()}`;
}

// What is on screen, for callers that need to know a toast went away.
const toasts = ref<ToastSpec[]>([]);
/** `generation` changes with every add, so a handler can tell whether the
 *  toast it belongs to is still the one on screen. */
const entries = new Map<string, { el: HTMLElement; generation: number }>();
let generations = 0;

function isCurrent(id: string, generation: number): boolean {
  return entries.get(id)?.generation === generation;
}

/** Text, variant and action: what an in-place update rewrites. */
function render(el: HTMLElement, toast: ToastSpec, generation: number): void {
  el.setAttribute('text', toast.message);
  if (toast.variant) el.setAttribute('variant', toast.variant);
  else el.removeAttribute('variant');
  el.querySelectorAll(':scope > [slot="actions"]').forEach((b) => b.remove());
  if (toast.actionLabel && toast.onAction) {
    const button = document.createElement('nldd-button');
    button.slot = 'actions';
    button.setAttribute('variant', 'secondary');
    button.setAttribute('size', 'sm');
    button.setAttribute('text', toast.actionLabel);
    button.addEventListener('click', () => {
      toast.onAction?.();
      // The action may have put a new toast under this id; that one stays.
      if (isCurrent(toast.id, generation)) removeToastImpl(toast.id);
    });
    el.append(button);
  }
}

function addToastImpl(spec: Omit<ToastSpec, 'id'> & { id?: string }): string {
  const id = spec.id ?? genId();
  const toast: ToastSpec = { ...spec, id };
  const generation = ++generations;
  const existing = entries.get(id);
  const previous = toasts.value.find((t) => t.id === id);
  // The list keeps the id throughout, so a watcher does not read a
  // replacement as a dismissal.
  toasts.value = [toast, ...toasts.value.filter((t) => t.id !== id)];

  if (existing && previous?.sticky && toast.sticky) {
    existing.generation = generation;
    render(existing.el, toast, generation);
    return id;
  }

  // Otherwise a new notification, with a fresh clock.
  existing?.el.remove();
  const el = document.createElement('nldd-notification');
  el.setAttribute('duration', toast.sticky ? '0' : String(TOAST_DURATION_MS));
  render(el, toast, generation);
  el.addEventListener('dismiss', () => {
    if (entries.get(id)?.el === el) removeToastImpl(id);
  });
  entries.set(id, { el, generation });
  // The region puts each arrival in front of the deck.
  document.body.append(el);
  return id;
}

function removeToastImpl(id: string) {
  entries.get(id)?.el.remove();
  entries.delete(id);
  toasts.value = toasts.value.filter((t) => t.id !== id);
}

function clearToastsImpl() {
  for (const { el } of entries.values()) el.remove();
  entries.clear();
  toasts.value = [];
}

export function useToastList() {
  return readonly(toasts);
}

export function useToast() {
  return {
    addToast: (spec: Omit<ToastSpec, 'id'> & { id?: string }) => addToastImpl(spec),
    removeToast: (id: string) => removeToastImpl(id),
    clearToasts: () => clearToastsImpl(),
  };
}

export const toastBus = {
  add: addToastImpl,
  remove: removeToastImpl,
  clear: clearToastsImpl,
};

export function _resetToastsForTests() {
  clearToastsImpl();
}
