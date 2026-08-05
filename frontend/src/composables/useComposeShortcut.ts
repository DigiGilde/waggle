import { onMounted, onUnmounted } from 'vue';

import { isEditableTarget } from '../lib/editableTarget';
import { useComposer } from '../stores/composer';

/** An open modal owns the keyboard; a single-key shortcut must not reach past it. */
function isModalOpen(): boolean {
  return document.querySelector('[aria-modal="true"], dialog[open]') !== null;
}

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
    if (isModalOpen()) return;
    e.preventDefault();
    composer.open();
  }

  onMounted(() => document.addEventListener('keydown', onKeyDown));
  onUnmounted(() => document.removeEventListener('keydown', onKeyDown));
}
