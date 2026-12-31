import { nextTick } from 'vue';

import { hidePanel, type PanelId } from '../stores/hiddenPanels';

/** NLDD draws a panel a few frames after it has room for it. */
const FOCUS_FRAMES = 10;
let nextLook = 0;
// From then on, where focus goes is up to the reader.
window.addEventListener('pointerdown', () => cancelAnimationFrame(nextLook), { capture: true });

/**
 * Focuses what `find` returns, as soon as it is there to be focused. When the
 * page then moves it to another panel, focus goes along.
 */
export function focusOnceDrawn(
  find: () => HTMLElement | null | undefined,
  framesLeft = FOCUS_FRAMES,
  hadFocus = false,
): void {
  const el = find();
  if (!hadFocus || document.activeElement === document.body) el?.focus();
  const hasFocus = !!el && document.activeElement === el;
  cancelAnimationFrame(nextLook);
  if (framesLeft === 0) return;
  nextLook = requestAnimationFrame(() => focusOnceDrawn(find, framesLeft - 1, hadFocus || hasFocus));
}

/** The button that was pressed goes, so focus follows to the one that takes over. */
export async function togglePanel(id: PanelId, hide: boolean): Promise<void> {
  hidePanel(id, hide);
  await nextTick();
  focusOnceDrawn(() => document.querySelector<HTMLElement>(`[data-panel-button~="${id}"]`));
}
