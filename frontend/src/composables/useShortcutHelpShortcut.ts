import { onMounted, onUnmounted } from 'vue';

import { isEditableTarget } from '../lib/editableTarget';
import { useShortcutHelp } from '../stores/shortcutHelp';

/** An open modal owns the keyboard; a single-key shortcut must not reach past it. */
function isModalOpen(): boolean {
  return document.querySelector('[aria-modal="true"], dialog[open]') !== null;
}

/**
 * Mount once at app root. `?` opens the keyboard-shortcut help. As a single-
 * character shortcut it never fires while typing in a field/editor or behind a
 * modal.
 */
export function useShortcutHelpShortcut() {
  const help = useShortcutHelp();

  function onKeyDown(e: KeyboardEvent) {
    // `?` is Shift+/ - allow Shift, but not the other modifiers.
    if (e.key !== '?' || e.ctrlKey || e.metaKey || e.altKey) return;
    if (isEditableTarget(e)) return;
    if (isModalOpen()) return;
    e.preventDefault();
    help.open();
  }

  onMounted(() => document.addEventListener('keydown', onKeyDown));
  onUnmounted(() => document.removeEventListener('keydown', onKeyDown));
}
