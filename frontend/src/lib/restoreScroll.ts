/**
 * Back, forward and a reload return to where the reader was. Beside the menu a
 * page scrolls in a pane of its own, which neither the browser nor vue-router
 * keeps a position for. Back and forward also return focus to the card it was
 * on, such as the one that opened the page they lead back from.
 *
 * A route renders ahead of the rows its NLDD lists draw, so the page is too
 * short at first, and a position past its end is clamped to it.
 */
import type { Router } from 'vue-router';

import { mainScroller } from './scrollport';

const STORAGE_KEY = 'waggle:scroll-v1';
/** A page that has not grown back by then is shorter than it was left. */
const MAX_FRAMES = 30;
/** Web components still shift the layout for a few frames after their rows are there. */
const STEADY_FRAMES = 3;
/** From here on the page is the reader's to move. */
const READER_INPUT = ['wheel', 'touchmove', 'keydown', 'pointerdown'] as const;

/** Per history entry, under the number vue-router gives it. */
let places: Record<string, number> = {};
/**
 * The same for the card with focus, or the row (`data-row-id`) where one card
 * can have more of them. Not kept for a reload, which starts at the top.
 */
const focusedCards = new Map<string, string>();
let entry = '';

function currentEntry(): string {
  return String((window.history.state as { position?: number } | null)?.position ?? 0);
}

function load(): Record<string, number> {
  try {
    return JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? '{}') as Record<string, number>;
  } catch {
    return {};
  }
}

/** Notes where every page is left. */
export function rememberScroll(router: Router): void {
  places = load();
  const note = () => {
    places[entry] = mainScroller().scrollTop;
    const card = document.activeElement?.closest<HTMLElement>('[data-card-id][tabindex], [data-row-id]');
    if (card) focusedCards.set(entry, (card.dataset.cardId ?? card.dataset.rowId)!);
    else focusedCards.delete(entry);
  };
  router.beforeResolve((_to, from) => {
    if (from.matched.length > 0) note();
  });
  router.afterEach((_to, _from, failure) => {
    if (!failure) entry = currentEntry();
  });
  window.addEventListener('pagehide', () => {
    note();
    try {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(places));
    } catch {
      /* storage unavailable - a reload starts at the top */
    }
  });
}

function nextFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

/** One that is gone leaves focus to go to the title of the page. */
function restoreFocus(): void {
  const id = CSS.escape(focusedCards.get(entry) ?? '');
  const card = id && document.querySelector<HTMLElement>(`[data-card-id="${id}"][tabindex], [data-row-id="${id}"]`);
  // A tour counts focus in what it points at as that step done, and would move on.
  if (!card || card.closest('nldd-just-in-time-education[active]')) return;
  card.focus({ preventScroll: true });
}

/**
 * Follows the page to where it was left while it grows, until it is there and
 * has stopped growing, or MAX_FRAMES have passed. It stops once the reader
 * moves the page or goes on to another one (`isCurrent`).
 */
export async function restoreScroll(isCurrent: () => boolean): Promise<void> {
  restoreFocus();
  const top = places[entry] ?? 0;
  if (top === 0) {
    mainScroller().scrollTop = 0;
    return;
  }
  let readerMoved = false;
  const onInput = () => {
    readerMoved = true;
  };
  for (const type of READER_INPUT) {
    window.addEventListener(type, onInput, { capture: true, passive: true });
  }
  try {
    let height = -1;
    let steady = 0;
    let reached = false;
    for (let frame = 0; frame < MAX_FRAMES && steady < STEADY_FRAMES; frame++) {
      await nextFrame();
      if (readerMoved || !isCurrent()) return;
      const page = mainScroller();
      const now = page.scrollHeight;
      const reaches = now - page.clientHeight >= top;
      // Every frame until it is there, and the browser clamps: the reader is
      // not shown the top first, and a page that came back shorter is at its
      // end as soon as its rows are drawn.
      if (!reached) page.scrollTop = top;
      reached ||= reaches;
      steady = reaches && now === height ? steady + 1 : 0;
      height = now;
    }
    // Once more, for what shifted since.
    mainScroller().scrollTop = top;
  } finally {
    for (const type of READER_INPUT) {
      window.removeEventListener(type, onInput, { capture: true });
    }
  }
}
