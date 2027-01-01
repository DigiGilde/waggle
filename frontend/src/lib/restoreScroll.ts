/**
 * Back and forward return to where the reader was. A route renders ahead of
 * the rows its NLDD lists draw, so the page is too short at first, and a
 * position past its end is clamped to it.
 */

/** A page that has not grown back by then is shorter than it was left. */
const MAX_FRAMES = 30;
/** Web components still shift the layout for a few frames after their rows are there. */
const STEADY_FRAMES = 3;
/** From here on the page is the reader's to move. */
const READER_INPUT = ['wheel', 'touchmove', 'keydown', 'pointerdown'] as const;

function nextFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

/**
 * Follows the page to `position` while it grows, until it is there and has
 * stopped growing, or MAX_FRAMES have passed. Resolves whether the caller
 * should scroll once more, for what shifted since. It should not once the
 * reader moved the page or went on to another one (`isCurrent`).
 */
export async function whenTallEnough(
  position: { left: number; top: number },
  isCurrent: () => boolean,
): Promise<boolean> {
  const page = document.documentElement;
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
      if (readerMoved || !isCurrent()) return false;
      const now = page.scrollHeight;
      const reaches = now - window.innerHeight >= position.top;
      // Every frame until it is there, and the browser clamps: the reader is
      // not shown the top first, and a page that came back shorter is at its
      // end as soon as its rows are drawn.
      if (!reached) window.scrollTo(position);
      reached ||= reaches;
      steady = reaches && now === height ? steady + 1 : 0;
      height = now;
    }
    return true;
  } finally {
    for (const type of READER_INPUT) {
      window.removeEventListener(type, onInput, { capture: true });
    }
  }
}
