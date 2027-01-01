import type { JSHandle, Locator, Page } from '@playwright/test';

/** The menu: a panel beside the page, or over it on a narrow screen. */
export function menu(page: Page): Locator {
  return page.locator('nldd-page[accessible-label="Menu"]');
}

/** The panel over the page, on a narrow screen. */
export function sheet(page: Page): Locator {
  return page.locator('nldd-sheet > nldd-page:not([hidden])');
}

/** The panel of a page between the menu and the page itself, by its button. */
export function panel(page: Page, name: 'Teams' | 'Kanalen' | 'Categorieën'): Locator {
  const place = name === 'Kanalen' ? 'secondary-sidebar' : 'primary-sidebar';
  return page.locator(`nldd-navigation-split-view nldd-navigation-split-view[slot="main"] > nldd-page[slot="${place}"]`);
}

/** The page itself, without the menu and any other panel beside it. */
export function mainPage(page: Page): Locator {
  return page.locator('nldd-page[slot="main"]');
}

/** The page of a saved message, once that is the one on screen. */
export function messagePage(page: Page): Locator {
  return mainPage(page).filter({ has: page.getByRole('heading', { level: 1, name: /^Bericht/ }) });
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
