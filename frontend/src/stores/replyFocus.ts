// One-shot signal so 'r' can ask the card-detail modal to focus its reply
// editor once it mounts. CardDetailsModal is opened by the route (NogTeDoen,
// ReadingList, Notities) via useSelectedCard, not by the card row itself, so
// there is no direct handle to pass a "focus me" instruction through -
// same reason useComposer.ts carries a module-level ref instead of a prop.
import { ref } from 'vue';

const pendingCardId = ref<string | null>(null);

/** Requested by CardRow's 'r' handler, right before it opens the card. */
export function requestReplyFocus(cardId: string): void {
  pendingCardId.value = cardId;
}

/**
 * Called by CardDetailsModal on mount. Consumes (clears) the request so a
 * later plain open of the same card does not refocus the editor. Returns
 * false for every card that isn't the one 'r' was pressed on.
 */
export function consumeReplyFocus(cardId: string): boolean {
  if (pendingCardId.value !== cardId) return false;
  pendingCardId.value = null;
  return true;
}

export function _resetReplyFocusForTests(): void {
  pendingCardId.value = null;
}
