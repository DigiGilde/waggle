import { ref } from 'vue';

// Tracks only open/closed; the search term itself lives per-page since
// each page filters its own content.
const isOpen = ref(false);

export function useSearchOverlay() {
  return {
    isOpen,
    open() {
      isOpen.value = true;
    },
    close() {
      isOpen.value = false;
    },
    toggle() {
      isOpen.value = !isOpen.value;
    },
  };
}

/** Reset state (for tests - call in beforeEach). */
export function resetSearchOverlay() {
  isOpen.value = false;
}
