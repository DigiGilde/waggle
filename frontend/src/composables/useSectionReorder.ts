import { computeReorderPosition } from '../lib/cardReorder';
import type { Card } from '../types/api';

interface PatchMutation {
  mutate: (args: { id: string; position: number }) => void;
}

interface ReorderEvent {
  activeId: string;
  overId: string;
  dropPosition: 'before' | 'after';
}

/**
 * Wraps the section-reorder glue used by Focus + Leeslijst: take the
 * current section list and a SortableSection reorder-event, compute the
 * server-side position, and dispatch the patch mutation.
 *
 * Returns a function so each page can curry the section list at the
 * call-site (allowing one shared handler to be used for multiple
 * sections within the same route).
 */
export function useSectionReorder(patch: PatchMutation) {
  return function handleReorder(list: Card[], event: ReorderEvent): void {
    const nextPos = computeReorderPosition({
      list,
      activeId: event.activeId,
      overId: event.overId,
      dropPosition: event.dropPosition,
    });
    if (nextPos === null) return;
    patch.mutate({ id: event.activeId, position: nextPos });
  };
}
