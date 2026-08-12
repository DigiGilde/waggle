import type { Card } from '../types/api';

/**
 * Compute the new position for a drag-reordered card within a single
 * desc-sorted section.
 *
 * Position semantics: descending - higher position renders higher in the
 * list. Caller is responsible for the actual `patch.mutate({ position })`.
 *
 * `dropPosition` matches the visual indicator the user saw mid-drag:
 *   - 'before' = land ABOVE overCard (between overCard and the card above it).
 *   - 'after'  = land BELOW overCard (between overCard and the card below it).
 *
 * Returns null when there is no work to do (active === over, missing ids).
 */
export function computeReorderPosition(args: {
  list: Card[];
  activeId: string;
  overId: string;
  dropPosition: 'before' | 'after';
}): number | null {
  const { list, activeId, overId, dropPosition } = args;
  if (activeId === overId) return null;

  const activeIdx = list.findIndex((c) => c.id === activeId);
  const overIdx = list.findIndex((c) => c.id === overId);
  if (activeIdx < 0 || overIdx < 0) return null;

  const overCard = list[overIdx];

  // Find the card on the relevant side of overCard, skipping the active
  // card (which is being moved out of its current slot).
  function neighborAbove(idx: number): Card | undefined {
    for (let i = idx - 1; i >= 0; i--) {
      if (list[i].id !== activeId) return list[i];
    }
    return undefined;
  }
  function neighborBelow(idx: number): Card | undefined {
    for (let i = idx + 1; i < list.length; i++) {
      if (list[i].id !== activeId) return list[i];
    }
    return undefined;
  }

  let lower: number;
  let upper: number;
  if (dropPosition === 'after') {
    // Slot below overCard (between overCard and the card-below).
    upper = overCard.position;
    const below = neighborBelow(overIdx);
    lower = below?.position ?? overCard.position - 100;
  } else {
    // Slot above overCard (between overCard and the card-above).
    lower = overCard.position;
    const above = neighborAbove(overIdx);
    upper = above?.position ?? overCard.position + 100;
  }

  let nextPos = Math.floor((lower + upper) / 2);
  if (nextPos === lower || nextPos === upper) {
    // No integer fits between the neighbours; pick a value that still sorts
    // to the right side, at the cost of landing one slot past the intended
    // spot. Reachable only on a stale list: the server renumbers the column
    // after every position patch, and the last gap a midpoint can split is 3.
    nextPos = dropPosition === 'after' ? lower - 1 : upper + 1;
  }
  return nextPos;
}
