import { onUnmounted, ref } from 'vue';

import { personalSweeps } from '../lib/localTraces';

const LS_PREFIX = 'waggle:draft:reply:';
const DEBOUNCE_MS = 500;

function keyFor(cardId: string): string {
  return `${LS_PREFIX}${cardId}`;
}

/**
 * Draft store for reply composer - reads initial value from LocalStorage on
 * mount and debounces writes. A write still pending at unmount, or when the
 * page itself goes away, is made then.
 * `clear()` is synchronous (no debounce) so callers can guarantee the draft is
 * gone after a successful send. With `persist` off it only holds the text in
 * memory.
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
  const sweepsAtStart = personalSweeps();

  function write(): void {
    pendingWrite = null;
    // The session ended with this field still on screen: no copy goes back.
    if (personalSweeps() !== sweepsAtStart) return;
    try {
      if (text.value) {
        window.localStorage.setItem(keyFor(cardId), text.value);
      } else {
        window.localStorage.removeItem(keyFor(cardId));
      }
    } catch {
      // Storage quota / private mode - silently drop; UX survives.
    }
  }

  function setText(next: string): void {
    text.value = next;
    if (pendingWrite !== null) window.clearTimeout(pendingWrite);
    if (!persist) return;
    pendingWrite = window.setTimeout(write, DEBOUNCE_MS);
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

  // Leaving inside the debounce must not cost the last words typed: for a
  // target without a server copy this is the only one.
  function flush(): void {
    if (pendingWrite === null) return;
    window.clearTimeout(pendingWrite);
    write();
  }

  // A reload or a closed tab unmounts nothing.
  window.addEventListener('pagehide', flush);
  onUnmounted(() => {
    window.removeEventListener('pagehide', flush);
    flush();
  });

  return { text, setText, clear };
}
