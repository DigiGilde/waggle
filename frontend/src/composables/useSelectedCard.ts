import { computed, ref, shallowRef, watch, type ComputedRef, type Ref } from 'vue';

import { api } from '../api/client';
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
 *
 * A card the list does not hold is fetched by id: GET /api/cards caps the
 * completed cards it returns, so rows on the overview pages routinely point
 * at cards outside that window.
 */
export function useSelectedCard(cardListGetter: () => Card[]): UseSelectedCard {
  const selectedId = ref<string | null>(null);
  const fetched = shallowRef<Card | null>(null);
  const requestedId = ref<string | null>(null);

  const fromList = computed<Card | null>(() => {
    if (!selectedId.value) return null;
    return cardListGetter().find((c) => c.id === selectedId.value) ?? null;
  });

  const selected = computed<Card | null>(() => {
    if (!selectedId.value) return null;
    if (fromList.value) return fromList.value;
    return fetched.value?.id === selectedId.value ? fetched.value : null;
  });

  watch(
    [selectedId, fromList],
    ([id, inList]) => {
      if (!id || inList || requestedId.value === id) return;
      requestedId.value = id;
      void api
        .get<Card>(`/api/cards/${id}`)
        .then((card) => {
          fetched.value = card;
        })
        .catch(() => {
          // Deleted or not ours: leave the modal closed.
        });
    },
    { immediate: true },
  );

  function open(id: string): void {
    selectedId.value = id;
  }

  function close(): void {
    selectedId.value = null;
  }

  return { selectedId, selected, open, close };
}
