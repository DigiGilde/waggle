import { onUnmounted, ref } from 'vue';

const LS_PREFIX = 'waggle:draft:reply:';
const DEBOUNCE_MS = 500;

function keyFor(cardId: string): string {
  return `${LS_PREFIX}${cardId}`;
}

/**
 * Draft store for reply composer - reads initial value from LocalStorage on
 * mount and debounces writes. `clear()` is synchronous (no debounce) so callers
 * can guarantee the draft is gone after a successful send. With `persist` off
 * it only holds the text in memory.
 */
export function useReplyDraft(cardId: string, persist = true) {
  function readFromStorage(): string {
    if (!persist) return '';
    try {
      return window.localStorage.getItem(keyFor(cardId)) ?? '';
    } catch {
      return '';
    }
  }

  const text = ref<string>(readFromStorage());
  let pendingWrite: ReturnType<typeof setTimeout> | null = null;

  function setText(next: string): void {
    text.value = next;
    if (pendingWrite !== null) window.clearTimeout(pendingWrite);
    if (!persist) return;
    pendingWrite = window.setTimeout(() => {
      try {
        if (next) {
          window.localStorage.setItem(keyFor(cardId), next);
        } else {
          window.localStorage.removeItem(keyFor(cardId));
        }
      } catch {
        // Storage quota / private mode - silently drop; UX survives.
      }
    }, DEBOUNCE_MS);
  }

  function clear(): void {
    if (pendingWrite !== null) window.clearTimeout(pendingWrite);
    pendingWrite = null;
    text.value = '';
    try {
      window.localStorage.removeItem(keyFor(cardId));
    } catch {
      // ignore
    }
  }

  onUnmounted(() => {
    if (pendingWrite !== null) window.clearTimeout(pendingWrite);
  });

  return { text, setText, clear };
}
