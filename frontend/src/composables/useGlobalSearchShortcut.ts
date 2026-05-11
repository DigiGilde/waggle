import { onMounted, onUnmounted } from 'vue';

import { useSearchOverlay } from '../stores/searchOverlay';

function isEditableTarget(el: EventTarget | null): boolean {
  if (!el || !(el instanceof HTMLElement)) return false;
  const tag = el.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (el.isContentEditable) return true;
  return false;
}

/**
 * Mount once at app root. Ctrl/Cmd+/ is left alone (browser/IDE convention).
 */
export function useGlobalSearchShortcut() {
  const overlay = useSearchOverlay();

  function onKeyDown(e: KeyboardEvent) {
    if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return;
    if (isEditableTarget(e.target)) return;
    e.preventDefault();
    overlay.open();
  }

  onMounted(() => document.addEventListener('keydown', onKeyDown));
  onUnmounted(() => document.removeEventListener('keydown', onKeyDown));
}
