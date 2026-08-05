// Module-level open-state for the keyboard-shortcut help overlay, so the `?`
// shortcut can toggle the single app-global panel.
import { readonly, ref } from 'vue';

const isOpen = ref(false);

export function useShortcutHelp() {
  return {
    isOpen: readonly(isOpen),
    open() {
      isOpen.value = true;
    },
    close() {
      isOpen.value = false;
    },
  };
}
