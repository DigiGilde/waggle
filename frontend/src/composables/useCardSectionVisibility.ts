import { ref, watch, type Ref } from 'vue';

function keyFor(cardId: string): string {
  return `waggle:card:${cardId}:notes-visible`;
}

function readPref(cardId: string): boolean | null {
  try {
    const v = window.localStorage.getItem(keyFor(cardId));
    if (v === '1') return true;
    if (v === '0') return false;
    return null;
  } catch {
    return null;
  }
}

function writePref(cardId: string, value: boolean): void {
  try {
    window.localStorage.setItem(keyFor(cardId), value ? '1' : '0');
  } catch {
    // Storage quota / private mode - silently drop; UX survives.
  }
}

/**
 * Per-card visibility state for the notes editor in the card-detail modal.
 * Notes are hidden unless the card already has note content; once the user
 * toggles the section, the choice is stored in LocalStorage and overrides the
 * default the next time the modal opens for that card.
 *
 * Getters, not plain values: the modal keeps the same component instance
 * while stepping through a section with j/k, so a captured-once cardId would
 * keep reading/writing the previous card's preference.
 */
export function useCardSectionVisibility(
  cardId: () => string,
  hasNotes: () => boolean,
): {
  showNotes: Ref<boolean>;
  toggleNotes: () => void;
} {
  let activeId = cardId();
  const showNotes = ref(readPref(activeId) ?? hasNotes());

  // Re-reading the (possibly absent) stored preference on a card change is not
  // a user choice, so it must not persist - only toggleNotes below writes.
  watch(cardId, (id) => {
    activeId = id;
    showNotes.value = readPref(id) ?? hasNotes();
  });

  return {
    showNotes,
    toggleNotes: () => {
      showNotes.value = !showNotes.value;
      writePref(activeId, showNotes.value);
    },
  };
}
