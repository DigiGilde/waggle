import { onScopeDispose, readonly, ref, watch, type Ref } from 'vue';

const STEP_PX = 16;

/** What the reader is looking at in a pane: the element at its middle, or
 *  the first below that. Not one that starts above the pane: it holds more than
 *  is in view, and what moved is somewhere inside it. */
function inView(pane: Element): Element | null {
  const { left, right, top, bottom } = pane.getBoundingClientRect();
  const end = Math.min(bottom, window.innerHeight);
  for (let y = (Math.max(top, 0) + end) / 2; y < end; y += STEP_PX) {
    const el = document.elementFromPoint((left + right) / 2, y);
    if (el && pane.contains(el) && el.getBoundingClientRect().top >= Math.max(top, 0)) return el;
  }
  return null;
}

/**
 * Whether a split view has the `minWidth` its panes need to stand side by side.
 * NLDD decides the same from the same width, and does not say so.
 *
 * Where that changes, as on a phone that is turned, NLDD hands the scrolling
 * from the document to the panes, or back, and starts at the top. What the
 * reader was looking at is brought back into view.
 */
export function useSideBySide(
  splitView: Readonly<Ref<HTMLElement | null>>,
  minWidth: number,
): Readonly<Ref<boolean>> {
  const sideBySide = ref(document.documentElement.clientWidth >= minWidth);
  let reading: Element[] = [];

  // The event comes before the observers through which NLDD hears of the new width.
  function noteReading(): void {
    const fits = document.documentElement.clientWidth >= minWidth;
    if (fits === sideBySide.value) return;
    reading = [...(splitView.value?.children ?? [])].flatMap((pane) => inView(pane) ?? []);
  }
  window.addEventListener('resize', noteReading);

  const observer = new ResizeObserver(([entry]) => {
    sideBySide.value = entry!.contentRect.width >= minWidth;
  });
  watch(splitView, (el, before) => {
    if (before) observer.unobserve(before);
    if (el) observer.observe(el);
  }, { flush: 'post', immediate: true });

  watch(sideBySide, () => {
    requestAnimationFrame(() => {
      for (const el of reading) el.scrollIntoView({ block: 'center', behavior: 'instant' });
      reading = [];
    });
  }, { flush: 'post' });

  onScopeDispose(() => {
    window.removeEventListener('resize', noteReading);
    observer.disconnect();
  });
  return readonly(sideBySide);
}
