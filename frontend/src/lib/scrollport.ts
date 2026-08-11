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
