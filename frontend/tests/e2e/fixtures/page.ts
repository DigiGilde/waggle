import type { JSHandle, Locator, Page } from '@playwright/test';

/** The menu: a panel beside the page, or a page of its own on a narrow screen. */
export function menu(page: Page): Locator {
  return page.locator('nldd-page[slot="primary-sidebar"]');
}

/** The page itself, without the menu beside it. */
export function mainPage(page: Page): Locator {
  return page.locator('nldd-page[slot="main"]');
}

/** What scrolls the page: its own pane beside the menu, the document without. */
export function scroller(page: Page): Promise<JSHandle<Element>> {
  return mainPage(page).evaluateHandle(
    (el) => (el as unknown as { scrollTarget: Element }).scrollTarget,
  );
}

export async function scrollTop(page: Page): Promise<number> {
  return (await scroller(page)).evaluate((el) => el.scrollTop);
}

/** How far the page can scroll. */
export async function scrollMax(page: Page): Promise<number> {
  return (await scroller(page)).evaluate((el) => el.scrollHeight - el.clientHeight);
}

export async function scrollPageTo(page: Page, top: number): Promise<void> {
  await (await scroller(page)).evaluate(
    (el, to) => el.scrollTo({ top: to, behavior: 'instant' }),
    top,
  );
}

export async function scrollPageBy(page: Page, by: number): Promise<void> {
  await (await scroller(page)).evaluate(
    (el, dy) => el.scrollBy({ top: dy, behavior: 'instant' }),
    by,
  );
}

export async function scrollPageToEnd(page: Page): Promise<void> {
  await scrollPageTo(page, await scrollMax(page));
}
