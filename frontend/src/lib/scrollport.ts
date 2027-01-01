/**
 * Centring a message in the modal body.
 *
 * scrollIntoView cannot be used for this: it scrolls every scrollable ancestor,
 * and overflow:hidden only stops the *user* from scrolling. It drags
 * nldd-window's .window along, which puts the modal header outside the box with
 * nothing able to scroll it back.
 */

/** How many frames a clamped write is re-asserted before giving up. */
const RETRY_FRAMES = 3;

/** First ancestor that really scrolls, starting at the element itself. */
export function scrollParent(el: HTMLElement | null): HTMLElement | null {
  for (let node = el; node; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node);
    if ((overflowY === 'auto' || overflowY === 'scroll') && node.scrollHeight > node.clientHeight) {
      return node;
    }
  }
  return null;
}

/**
 * First ancestor that may scroll, whether or not it overflows yet. Centring runs
 * while the panel's content is still arriving, and at that moment the modal body
 * can still be exactly as tall as its content.
 */
function scrollportOf(el: HTMLElement | null): HTMLElement | null {
  for (let node = el; node; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node);
    if (overflowY === 'auto' || overflowY === 'scroll') return node;
  }
  return null;
}

/** Centre `anchor` in its own scrollport, leaving every other ancestor alone. */
export function centerInScrollport(anchor: HTMLElement, framesLeft = RETRY_FRAMES): void {
  const scroller = scrollportOf(anchor);
  if (!scroller) return;
  const a = anchor.getBoundingClientRect();
  const s = scroller.getBoundingClientRect();
  const target = scroller.scrollTop + a.top - s.top - (scroller.clientHeight - a.height) / 2;
  scroller.scrollTop = target;
  // A short scrollHeight clamps the write: the modal window is still growing to
  // its max height while the panel's messages lay out. Re-measure next frame.
  if (framesLeft <= 0 || scroller.scrollTop >= target - 1) return;
  requestAnimationFrame(() => {
    if (anchor.isConnected) centerInScrollport(anchor, framesLeft - 1);
  });
}

/** What scrolls the page `el` is on: the pane of its nldd-page, or the document. */
export function pageScroller(el: Element | null): Element {
  const page = el?.closest<HTMLElement & { scrollTarget?: Element }>('nldd-page');
  return page?.scrollTarget ?? document.documentElement;
}

/** What scrolls the page on screen. */
export function mainScroller(): Element {
  return pageScroller(document.querySelector('nldd-page[landmarks="page"]'));
}

/** Where in the window the page of `el` shows, below its bar. */
export function pageView(el: Element): { top: number; bottom: number } {
  const bar = el.closest('nldd-page')?.querySelector(':scope > [slot="header"]');
  const scroller = pageScroller(el);
  // In a sheet that is still on its way in, both edges are below the window.
  const bottom = scroller === document.documentElement ? window.innerHeight : scroller.getBoundingClientRect().bottom;
  return { top: bar?.getBoundingClientRect().bottom ?? 0, bottom };
}

/** How many frames a held position is re-asserted: web components inside the
 *  new content upgrade and grow after the first paint. */
const HOLD_FRAMES = 10;

/**
 * Keep the reading position while content lands above it: note where the
 * element `find` returns sits now, and scroll by however far it has moved when
 * the returned function runs, and again for the next few frames. `find` is
 * called each time, so an element that was re-created under the same selector
 * still counts.
 */
export function holdPosition(find: () => Element | null): () => void {
  const top = find()?.getBoundingClientRect().top;
  let frame = 0;
  const restore = (framesLeft: number): void => {
    const el = find();
    if (top === undefined || !el) return;
    const delta = el.getBoundingClientRect().top - top;
    if (Math.abs(delta) >= 1) {
      const scroller = scrollParent(el as HTMLElement) ?? pageScroller(el);
      scroller.scrollTop += delta;
    }
    cancelAnimationFrame(frame);
    if (framesLeft > 0) frame = requestAnimationFrame(() => restore(framesLeft - 1));
  };
  return () => restore(HOLD_FRAMES);
}
