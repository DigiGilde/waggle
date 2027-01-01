import { ref, type Ref } from 'vue';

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
 * Whether the page of a card shows its notes. Not unless the card already has
 * some, until the user chooses. That is kept in LocalStorage for each card.
 */
export function useCardSectionVisibility(cardId: string, hasNotes: boolean): {
  showNotes: Ref<boolean>;
  toggleNotes: () => void;
} {
  const showNotes = ref(readPref(cardId) ?? hasNotes);
  return {
    showNotes,
    toggleNotes: () => {
      showNotes.value = !showNotes.value;
      writePref(cardId, showNotes.value);
    },
  };
}
