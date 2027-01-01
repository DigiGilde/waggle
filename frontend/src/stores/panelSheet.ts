import { nextTick, ref, shallowRef } from 'vue';

import type { PanelId } from './hiddenPanels';

/** Whether a panel is over the page, where there is no room for it beside it. */
export const isSheetOpen = ref(false);

/** The one that shows. A step back in it leads to the one before it. */
export const sheetPanel = ref<PanelId>('menu');

/** The sheet while it is drawn, for a page to put a panel of its own in (Teleport). */
export const sheetHost = shallowRef<HTMLElement | null>(null);

export function openSheet(panel: PanelId): void {
  sheetPanel.value = panel;
  isSheetOpen.value = true;
}

/** On to another panel in the sheet, with focus on that row, or on the panel without it. */
export async function showInSheet(panel: PanelId, row?: string): Promise<void> {
  sheetPanel.value = panel;
  await nextTick();
  const page = sheetHost.value?.querySelector<HTMLElement>(':scope > nldd-page:not([hidden])');
  const target = row && page?.querySelector<HTMLElement>(row);
  (target || page)?.focus({ focusVisible: false });
}

let afterClose: (() => void) | undefined;

/**
 * What opens a window of its own goes in `then`: a window gives focus back to
 * what had it before, which has to be on the page by then and not in the sheet.
 */
export function closeSheet(then?: () => void): void {
  afterClose = then;
  isSheetOpen.value = false;
}

/** It has slid away. */
export function onSheetClosed(): void {
  const then = afterClose;
  afterClose = undefined;
  then?.();
}
