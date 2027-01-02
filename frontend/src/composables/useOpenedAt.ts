import { onScopeDispose, shallowRef, watch } from 'vue';

import { PAGE_TITLE_ID } from '../lib/pageFocus';
import { refElement } from '../lib/refElement';
import { placeWhileGrowing } from '../lib/scrollport';

const PLACED = 'openedAtPlaced';

/**
 * For a page that opens at something further down. Returns a function ref for
 * that element, which gets focus and is kept in view until the reader moves.
 */
export function useOpenedAt(): (ref: unknown) => void {
  // Kept in the history entry: a reload or a step back returns to where the
  // reader was.
  let readerMoved = Boolean((history.state as Record<string, unknown> | null)?.[PLACED]);
  let stopPlacing = (): void => {};
  onScopeDispose(() => stopPlacing());

  const target = shallowRef<HTMLElement | null>(null);
  watch(
    target,
    (el) => {
      stopPlacing();
      if (!el || readerMoved) return;
      history.replaceState({ ...history.state, [PLACED]: true }, '');
      const place = (): void => {
        // Does nothing while the element around it has yet to draw its slot.
        // By then the title may have taken focus.
        const active = document.activeElement;
        if (active === document.body || active?.id === PAGE_TITLE_ID) el.focus({ preventScroll: true });
        el.scrollIntoView({ block: 'center' });
      };
      place();
      // Not the page itself: in a pane that keeps its height.
      stopPlacing = placeWhileGrowing(el.closest('nldd-page > *') ?? el, place, () => {
        readerMoved = true;
      });
    },
    { flush: 'post' },
  );

  return (ref) => {
    target.value = refElement(ref);
  };
}
