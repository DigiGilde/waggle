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
 */
export function useCardSectionVisibility(
  cardId: string,
  hasNotes: boolean,
): {
  showNotes: Ref<boolean>;
  toggleNotes: () => void;
} {
  const showNotes = ref(readPref(cardId) ?? hasNotes);

  watch(showNotes, (v) => writePref(cardId, v));

  return {
    showNotes,
    toggleNotes: () => {
      showNotes.value = !showNotes.value;
    },
  };
}
