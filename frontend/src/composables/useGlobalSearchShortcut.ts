import { onMounted, onUnmounted } from 'vue';

import { isEditableTarget } from '../lib/editableTarget';
import { isOverlayOpen } from '../stores/overlayHost';
import { useSearchOverlay } from '../stores/searchOverlay';

/**
 * Mount once at app root. Ctrl/Cmd+/ is left alone (browser/IDE convention).
 */
export function useGlobalSearchShortcut() {
  const overlay = useSearchOverlay();

  function onKeyDown(e: KeyboardEvent) {
    if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return;
    if (isEditableTarget(e)) return;
    if (isOverlayOpen()) return;
    e.preventDefault();
    overlay.open();
  }

  onMounted(() => document.addEventListener('keydown', onKeyDown));
  onUnmounted(() => document.removeEventListener('keydown', onKeyDown));
}
