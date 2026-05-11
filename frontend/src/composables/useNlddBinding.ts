import { ref, type Ref } from 'vue';

/**
 * Centralizes the dual-fallback pattern for nldd-* form events.
 * Lit components dispatch CustomEvent with detail.value; native form elements
 * fill target.value. This helper handles both.
 */
export function useNlddBinding<T = string>(initial: T) {
  const value = ref<T>(initial) as Ref<T>;
  function onEvent(e: Event) {
    const ce = e as CustomEvent<{ value: T }>;
    const target = e.target as (HTMLInputElement | HTMLSelectElement | null);
    const next = ce.detail?.value ?? target?.value as T | undefined;
    if (next !== undefined) value.value = next;
  }
  return { value, onEvent };
}
