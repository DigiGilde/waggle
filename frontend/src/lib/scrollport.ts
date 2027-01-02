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

/** How many frames a clamped write is re-asserted before giving up. */
const RETRY_FRAMES = 3;

/**
 * Centre `el` in what shows of its page. Not with scrollIntoView, which also
 * moves everything around that page.
 */
export function centerInScrollport(el: HTMLElement, framesLeft = RETRY_FRAMES): void {
  const scroller = pageScroller(el);
  const { top, bottom } = el.getBoundingClientRect();
  const view = pageView(el);
  const target = scroller.scrollTop + (top + bottom - view.top - view.bottom) / 2;
  scroller.scrollTop = target;
  // A page that is still growing is too short, which clamps the write.
  if (framesLeft <= 0 || scroller.scrollTop >= target - 1) return;
  requestAnimationFrame(() => {
    if (el.isConnected) centerInScrollport(el, framesLeft - 1);
  });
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

// `click` too: assistive technology can send one without a pointer or a key.
const READER_MOVES = ['wheel', 'touchmove', 'pointerdown', 'keydown', 'click'] as const;

/**
 * Run `place` every time `content` changes height, for something opened at a
 * spot while what stands above it is still loading. Ends at the reader's first
 * move, which calls `onMove`, or when the returned function runs. An observer
 * also reports the size it starts with, so `place` runs once after the router
 * has scrolled a new page to its top.
 */
export function placeWhileGrowing(
  content: Element,
  place: () => void,
  onMove: () => void = () => {},
): () => void {
  const observer = new ResizeObserver(place);
  const stop = (): void => {
    observer.disconnect();
    for (const type of READER_MOVES) document.removeEventListener(type, moved, true);
  };
  const moved = (): void => {
    stop();
    onMove();
  };
  for (const type of READER_MOVES) {
    document.addEventListener(type, moved, { capture: true, passive: true });
  }
  observer.observe(content);
  return stop;
}
