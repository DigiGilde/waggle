import { onMounted, onUnmounted } from 'vue';
import { useRouter } from 'vue-router';

import { createShortcutDispatcher } from '../lib/shortcuts';

/**
 * Mount once at app root: one document-level keydown listener for every
 * registry shortcut.
 *
 * Capture phase is required: useCardKeyboardNav stopPropagation()s j/k/arrows
 * on the card-list container, which would strand a pending g-chord - the
 * chord only clears when this dispatcher sees the second key. Capture on
 * document always runs first, regardless of how descendants are wired.
 */
export function useGlobalShortcuts() {
  const router = useRouter();
  const dispatch = createShortcutDispatcher({ router });

  onMounted(() => document.addEventListener('keydown', dispatch, true));
  onUnmounted(() => document.removeEventListener('keydown', dispatch, true));
}
