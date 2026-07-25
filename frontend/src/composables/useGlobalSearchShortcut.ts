import { onMounted, onUnmounted } from 'vue';

import { isEditableTarget } from '../lib/editableTarget';
import { useSearchOverlay } from '../stores/searchOverlay';

/** An open modal owns the keyboard; a single-key shortcut must not reach past
 *  it to focus the search bar hidden behind it. Matches the card modal
 *  (aria-modal) and any native <dialog open>. */
function isModalOpen(): boolean {
  return document.querySelector('[aria-modal="true"], dialog[open]') !== null;
}

/**
 * Mount once at app root. Ctrl/Cmd+/ is left alone (browser/IDE convention).
 */
export function useGlobalSearchShortcut() {
  const overlay = useSearchOverlay();

  function onKeyDown(e: KeyboardEvent) {
    if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return;
    if (isEditableTarget(e)) return;
    if (isModalOpen()) return;
    e.preventDefault();
    overlay.open();
  }

  onMounted(() => document.addEventListener('keydown', onKeyDown));
  onUnmounted(() => document.removeEventListener('keydown', onKeyDown));
}
