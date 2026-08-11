// Module-level pub/sub: addToast() is also called from non-component code
// (e.g. mutation onError handlers), where a composable context would be
// unreachable. Module-level reactive state shared across all call sites.

import { readonly, ref } from 'vue';

export type ToastVariant = 'success' | 'error' | 'warning' | 'info';

export interface ToastSpec {
  id: string;
  message: string;
  variant?: ToastVariant;
  actionLabel?: string;
  onAction?: () => void;
  // 0 or undefined leaves the toast persistent; only positive values auto-dismiss.
  durationMs?: number;
}

let nextId = 0;
function genId(): string {
  nextId += 1;
  return `toast-${nextId}-${Date.now()}`;
}

// Module-level reactive list - all component instances share the same ref.
const toasts = ref<ToastSpec[]>([]);

function addToastImpl(spec: Omit<ToastSpec, 'id'> & { id?: string }): string {
  const id = spec.id ?? genId();
  const toast: ToastSpec = { ...spec, id };
  // Newest first - container renders in DOM order (top of stack). A
  // caller-supplied id replaces any existing toast with that id rather than
  // stacking a second one.
  toasts.value = [toast, ...toasts.value.filter((t) => t.id !== id)];
  return id;
}

function removeToastImpl(id: string) {
  toasts.value = toasts.value.filter((t) => t.id !== id);
}

function clearToastsImpl() {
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
  toasts.value = [];
}
