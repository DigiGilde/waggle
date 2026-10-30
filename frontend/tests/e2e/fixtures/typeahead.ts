import type { Page } from '@playwright/test';

/** @codemirror/autocomplete's default `interactionDelay`; the composer does not override it. */
const INTERACTION_DELAY_MS = 75;

/**
 * CodeMirror swallows the keys that act on a typeahead list (arrows, Enter,
 * Tab) for `interactionDelay` after the list opens, so nothing is picked. An
 * assertion that just saw the list can pass inside that window: on a busy
 * runner its first poll comes late and finds the list already there. Call this
 * between that assertion and the key.
 */
export async function letTypeaheadTakeKeys(page: Page): Promise<void> {
  await page.waitForTimeout(INTERACTION_DELAY_MS + 25);
}
