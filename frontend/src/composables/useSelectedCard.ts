import { computed, ref, type ComputedRef, type Ref } from 'vue';

import type { Card } from '../types/api';

interface UseSelectedCard {
  selectedId: Ref<string | null>;
  selected: ComputedRef<Card | null>;
  open: (id: string) => void;
  close: () => void;
}

/**
 * Shared "open card-detail-modal" state for Focus + Leeslijst routes.
 * Both routes track a single selected-card-id and look the card up in
 * their loaded list to feed CardDetailsModal. `cardListGetter` returns
 * the candidate cards (route-specific: Focus joins focus + leeslijst,
 * ReadingList just uses its data items).
 */
export function useSelectedCard(cardListGetter: () => Card[]): UseSelectedCard {
  const selectedId = ref<string | null>(null);

  const selected = computed<Card | null>(() => {
    if (!selectedId.value) return null;
    return cardListGetter().find((c) => c.id === selectedId.value) ?? null;
  });

  function open(id: string): void {
    selectedId.value = id;
  }

  function close(): void {
    selectedId.value = null;
  }

  return { selectedId, selected, open, close };
}
