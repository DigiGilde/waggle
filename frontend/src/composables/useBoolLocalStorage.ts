import { ref, watch } from 'vue';

/**
 * Persisted boolean state under a stable localStorage key.
 * Returns [value, toggle]. Reads stored value on setup; writes on every toggle.
 * Failures (private mode, quota) are silently swallowed and in-memory state still works.
 *
 * Note: stored as '1'/'0' for backward compat with the former React version.
 */
export function useBoolLocalStorage(key: string, defaultOpen: boolean) {
  const stored = (() => {
    try {
      const v = localStorage.getItem(key);
      if (v === null) return defaultOpen;
      return v === '1';
    } catch {
      return defaultOpen;
    }
  })();

  const value = ref(stored);

  function toggle() {
    // Only flip the ref - the watcher below handles persistence for both
    // toggle() and any direct .value assignment.
    value.value = !value.value;
  }

  // Persist any change (toggle or direct .value assignment) to localStorage.
  watch(value, (v) => {
    try {
      localStorage.setItem(key, v ? '1' : '0');
    } catch { /* swallow */ }
  });

  return [value, toggle] as const;
}
