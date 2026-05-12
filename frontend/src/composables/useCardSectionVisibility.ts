import { ref, watch, type Ref } from 'vue';

const LS_PREFIX = 'waggle:card:';

type SectionKind = 'notes' | 'reply';

function keyFor(cardId: string, kind: SectionKind): string {
  return `${LS_PREFIX}${cardId}:${kind}-visible`;
}

function readPref(cardId: string, kind: SectionKind): boolean | null {
  try {
    const v = window.localStorage.getItem(keyFor(cardId, kind));
    if (v === '1') return true;
    if (v === '0') return false;
    return null;
  } catch {
    return null;
  }
}

function writePref(cardId: string, kind: SectionKind, value: boolean): void {
  try {
    window.localStorage.setItem(keyFor(cardId, kind), value ? '1' : '0');
  } catch {
    // Storage quota / private mode - silently drop; UX survives.
  }
}

/**
 * Per-card visibility state for the notes editor and reply composer in the
 * card-detail modal. Defaults:
 *   - notes:  hidden unless the card already has note content
 *   - reply:  always shown
 *
 * Once the user toggles a section, the choice is stored in LocalStorage and
 * overrides the default the next time the modal opens for that card.
 */
export function useCardSectionVisibility(
  cardId: string,
  hasNotes: boolean,
): {
  showNotes: Ref<boolean>;
  showReply: Ref<boolean>;
  toggleNotes: () => void;
  toggleReply: () => void;
} {
  const notesPref = readPref(cardId, 'notes');
  const replyPref = readPref(cardId, 'reply');

  const showNotes = ref(notesPref ?? hasNotes);
  const showReply = ref(replyPref ?? true);

  watch(showNotes, (v) => writePref(cardId, 'notes', v));
  watch(showReply, (v) => writePref(cardId, 'reply', v));

  return {
    showNotes,
    showReply,
    toggleNotes: () => {
      showNotes.value = !showNotes.value;
    },
    toggleReply: () => {
      showReply.value = !showReply.value;
    },
  };
}
