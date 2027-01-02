import { readonly, ref } from 'vue';

// Tracks only open/closed; the search term itself lives per-page since
// each page filters its own content.
const isOpen = ref(false);
/** Counts every request to open, also while it is open already. */
const openings = ref(0);

export function useSearchOverlay() {
  return {
    isOpen,
    openings: readonly(openings),
    open() {
      isOpen.value = true;
      openings.value += 1;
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
