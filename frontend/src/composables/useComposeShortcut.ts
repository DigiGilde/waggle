import { onMounted, onUnmounted } from 'vue';

import { isEditableTarget } from '../lib/editableTarget';
import { useComposer } from '../stores/composer';
import { isOverlayOpen } from '../stores/overlayHost';

/**
 * Mount once at app root. `c` opens the new-message composer. As a single-
 * character shortcut it never fires while typing in a field/editor or behind a
 * modal.
 */
export function useComposeShortcut() {
  const composer = useComposer();

  function onKeyDown(e: KeyboardEvent) {
    if (e.key !== 'c' || e.ctrlKey || e.metaKey || e.altKey) return;
    if (isEditableTarget(e)) return;
    if (isOverlayOpen()) return;
    e.preventDefault();
    composer.open();
  }

  onMounted(() => document.addEventListener('keydown', onKeyDown));
  onUnmounted(() => document.removeEventListener('keydown', onKeyDown));
}
