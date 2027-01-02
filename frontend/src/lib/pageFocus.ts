import { nextTick } from 'vue';
import type { Router } from 'vue-router';

import { mainScroller } from './scrollport';

/** On the h1 of the page, or on the list of a panel that has the h1 in its bar. */
export const PAGE_TITLE_ID = 'page-title';

const SCROLL_KEYS = new Set(['PageUp', 'PageDown', 'Home', 'End', 'ArrowUp', 'ArrowDown', ' ']);

/** Whether nothing on the page has focus: it is on a panel beside it, or nowhere. */
function pageLacksFocus(): boolean {
  const active = document.activeElement;
  if (!active || active === document.body) return true;
  const page = active.closest('nldd-page');
  return page !== null && page !== document.getElementById(PAGE_TITLE_ID)?.closest('nldd-page');
}

export function focusTitle(): void {
  const title = document.getElementById(PAGE_TITLE_ID);
  if (!title) return;
  title.setAttribute('tabindex', '-1');
  // Without the ring: there is nothing to do with a title.
  title.focus({ preventScroll: true, focusVisible: false });
}

/**
 * Moves focus to the title of a page that was just opened, unless the page
 * put it somewhere itself. A screen reader then says where the reader is, and
 * the keys that scroll work on that page: beside the menu it scrolls in a pane
 * of its own, and those keys act on the pane with focus.
 */
export function installPageFocus(router: Router): void {
  router.afterEach(async (to, from, failure) => {
    if (failure || from.matched.length === 0 || to.path === from.path) return;
    await nextTick();
    // An NLDD field asked for focus before its first render takes it right
    // after that, unless focus went elsewhere in the meantime.
    await new Promise((resolve) => setTimeout(resolve));
    if (pageLacksFocus()) focusTitle();
  });
  // A page that was loaded rather than opened keeps focus at the top, before
  // the skip link. There it moves once such a key is pressed. A reader who has
  // pointed or tabbed somewhere has a place of their own, which the keys follow.
  const untouched = new AbortController();
  const options = { capture: true, signal: untouched.signal };
  window.addEventListener('pointerdown', () => untouched.abort(), options);
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Tab') {
      untouched.abort();
      return;
    }
    const inPane = mainScroller() !== document.documentElement;
    if (inPane && SCROLL_KEYS.has(e.key) && document.activeElement === document.body) focusTitle();
  }, options);
}
