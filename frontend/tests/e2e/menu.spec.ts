import type { Locator, Page } from '@playwright/test';

import { login } from './fixtures/login';
import {
  mainPage,
  menu,
  scrollMax,
  scrollPageTo,
  scrollPageToEnd,
  scrollTop,
  sheet,
} from './fixtures/page';
import { expect, test } from './fixtures/stack';

const title = (page: Page, name: string) => page.getByRole('heading', { level: 1, name });
const hide = (page: Page) => page.getByRole('button', { name: 'Menu verbergen' });
const show = (page: Page) => page.getByRole('button', { name: 'Menu tonen' });

/**
 * Every page long enough to scroll. The cards that other tests add to the same
 * account stay out of the list: one that comes or goes moves the page.
 */
async function makeLong(page: Page): Promise<void> {
  await page.route('**/api/cards/reading-list', (route) =>
    route.fulfill({ json: { items: [], total: 0, has_more: false } }),
  );
  await page.addInitScript(() => {
    const style = document.createElement('style');
    document.addEventListener('DOMContentLoaded', () => document.head.append(style));
    style.textContent = 'nldd-page[slot="main"] > :last-child { margin-bottom: 3000px; }';
  });
}

test.describe('beside the page', () => {
  test('opens a page without a reload, marks it, and the wordmark leads to Postvak', async ({ page }) => {
    await login(page);
    await expect(title(page, 'Doe nu')).toBeVisible();
    await expect(page).toHaveTitle('Doe nu - Nog te doen - Waggle');
    // Survives client-side navigation, dies on a full reload.
    await page.evaluate(() => { (window as unknown as { __spa: boolean }).__spa = true; });

    const item = menu(page).getByRole('link', { name: 'Leeslijst' });
    await item.click();
    await expect(page).toHaveURL(/\/leeslijst$/);
    await expect(title(page, 'Nog te lezen')).toBeFocused();
    await expect(title(page, 'Nog te lezen')).toHaveCSS('outline-style', 'none');
    await expect(page).toHaveTitle('Nog te lezen - Leeslijst - Waggle');
    await expect(item).toHaveAttribute('aria-current', 'page');
    await expect(menu(page).getByRole('link', { name: 'Nog te doen' })).not.toHaveAttribute('aria-current');
    expect(await page.evaluate(() => (window as unknown as { __spa?: boolean }).__spa)).toBe(true);

    await page.getByRole('link', { name: 'Waggle, naar Postvak' }).click();
    await expect(page).toHaveURL(/\/$/);
    await expect(title(page, 'Postvak')).toBeVisible();
  });

  test('an item opens in a new tab on ControlOrMeta-click', async ({ page, context }) => {
    await login(page);
    const opened = context.waitForEvent('page');
    await menu(page).getByRole('link', { name: 'Leeslijst' }).click({ modifiers: ['ControlOrMeta'] });
    const tab = await opened;
    await tab.waitForLoadState();
    await expect(tab).toHaveURL(/\/leeslijst$/);
    await expect(title(page, 'Doe nu')).toBeVisible();
  });

  test('stays where it is while the page scrolls, also with the keyboard right after a load', async ({ page }) => {
    await login(page);
    await makeLong(page);
    await page.goto('/leeslijst');
    await expect(title(page, 'Nog te lezen')).toBeVisible();
    const item = menu(page).getByRole('link', { name: 'Leeslijst' });
    const before = await item.boundingBox();

    await page.keyboard.press('PageDown');
    await expect.poll(() => scrollTop(page)).toBeGreaterThan(200);
    await scrollPageToEnd(page);
    await expect(title(page, 'Nog te lezen')).not.toBeInViewport();
    expect(await item.boundingBox()).toEqual(before);
  });

  test('back and a reload return to where the page was left', async ({ page }) => {
    await login(page);
    await makeLong(page);
    await page.goto('/leeslijst');
    await expect(title(page, 'Nog te lezen')).toBeVisible();
    await scrollPageTo(page, 700);

    await menu(page).getByRole('link', { name: 'Notities' }).click();
    await expect(title(page, 'Notities')).toBeVisible();
    expect(await scrollTop(page)).toBe(0);
    await page.goBack();
    await expect(title(page, 'Nog te lezen')).toBeVisible();
    await expect.poll(() => scrollTop(page)).toBe(700);

    await page.reload();
    await expect(title(page, 'Nog te lezen')).toBeAttached();
    await expect.poll(() => scrollTop(page)).toBe(700);
  });

  test('can be hidden and brought back, and the choice is remembered', async ({ page }) => {
    await login(page);
    await makeLong(page);
    await page.goto('/leeslijst');
    const { width: narrow } = (await mainPage(page).boundingBox())!;
    await scrollPageTo(page, 500);

    await hide(page).click();
    await expect(menu(page).getByRole('link', { name: 'Leeslijst' })).toBeHidden();
    await expect(show(page)).toBeFocused();
    expect((await mainPage(page).boundingBox())!.width).toBeGreaterThan(narrow);
    expect(await scrollTop(page)).toBe(500);

    await page.goto('/notities');
    await expect(title(page, 'Notities')).toBeVisible();
    await expect(menu(page).getByRole('link', { name: 'Notities' })).toBeHidden();
    await expect(hide(page)).toHaveCount(0);
    const name = page.getByRole('link', { name: 'Waggle, naar Postvak' });
    await expect(name).toHaveCount(0);

    await show(page).click();
    await expect(menu(page).getByRole('link', { name: 'Notities' })).toBeVisible();
    await expect(hide(page)).toBeFocused();
    await expect(show(page)).toHaveCount(0);
    await expect(name).toBeVisible();
  });

  test('makes way for the page once the screen is too narrow for both', async ({ page }) => {
    await login(page);
    await page.setViewportSize({ width: 969, height: 800 });
    await expect(menu(page).getByRole('link', { name: 'Nog te doen' })).toBeVisible();
    await expect(show(page)).toHaveCount(0);

    await menu(page).getByRole('link', { name: 'Notities' }).focus();
    await page.setViewportSize({ width: 968, height: 800 });
    await expect(menu(page).getByRole('link', { name: 'Nog te doen' })).toBeHidden();
    await expect(title(page, 'Doe nu')).toBeVisible();
    await expect(title(page, 'Doe nu')).toBeFocused();

    await page.goto('/notities');
    await show(page).click();
    await expect(menu(page).getByRole('link', { name: 'Notities' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(menu(page)).toHaveCount(0);
    await expect(show(page)).toBeFocused();
  });

  test('the search row stays against the bar of the page, and gives its focus back', async ({ page }) => {
    await login(page);
    await page.goto('/leeslijst');
    // Inside the list: the row sticks no longer than its list lasts.
    await page.addStyleTag({ content: '[role="search"] + * { margin-bottom: 3000px; }' });
    const search = page.getByRole('button', { name: /^Zoek in deze lijst/ });
    await search.click();
    const field = page.getByRole('searchbox');
    await expect(field).toBeFocused();

    await scrollPageTo(page, 500);
    const bar = (await mainPage(page).locator('nldd-top-title-bar').boundingBox())!;
    const row = (await page.getByRole('search').boundingBox())!;
    expect(Math.abs(row.y - (bar.y + bar.height))).toBeLessThanOrEqual(1);

    await page.keyboard.press('Escape');
    await expect(search).toBeFocused();
  });
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });


  /** Again and again: it slides in, and does not scroll before that is done. */
  async function wheelTo(page: Page, item: Locator): Promise<void> {
    await page.mouse.move(195, 300);
    await expect(async () => {
      await page.mouse.wheel(0, 900);
      await expect(item).toBeInViewport({ timeout: 200 });
    }).toPass();
  }

  test('comes over the page, and leads to another one', async ({ page }) => {
    await login(page);
    await page.goto('/meelezen');
    await show(page).tap();
    await expect(menu(page).getByRole('link', { name: 'Meelezen' })).toHaveAttribute('aria-current', 'page');
    await expect(page).toHaveURL(/\/meelezen$/);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

    await menu(page).getByRole('link', { name: 'Notities' }).tap();
    await expect(page).toHaveURL(/\/notities$/);
    await expect(title(page, 'Notities')).toBeFocused();
    await expect(menu(page)).toHaveCount(0);
    // The menu itself is no step on the way back.
    await page.goBack();
    await expect(title(page, 'Meelezen')).toBeVisible();
  });

  test('the button for it is in one place, whatever else a page has in its bar', async ({ page }) => {
    await login(page);
    const places: string[] = [];
    for (const path of ['/', '/nog-te-doen', '/leeslijst', '/notities', '/kanalen', '/instellingen']) {
      await page.goto(path);
      const { x, y, width } = (await show(page).boundingBox())!;
      expect(x + width).toBeGreaterThan(370);
      places.push(`${Math.round(x)},${Math.round(y)}`);
    }
    expect(new Set(places).size).toBe(1);
  });

  test('is a step back from the panel of a page, which has a new message at hand', async ({ page }) => {
    await login(page);
    await page.getByRole('button', { name: 'Categorieën tonen' }).tap();
    await sheet(page).getByRole('button', { name: 'Menu', exact: true }).tap();
    await expect(menu(page)).toBeFocused();
    await expect(menu(page).getByRole('link', { name: 'Nog te doen' })).toHaveAttribute('aria-current', 'page');
    await menu(page).getByRole('button', { name: 'Sluit' }).tap();
    await expect(sheet(page)).toHaveCount(0);

    await page.getByRole('button', { name: 'Categorieën tonen' }).tap();
    await sheet(page).getByRole('button', { name: 'Nieuw bericht' }).tap();
    await expect(page.getByRole('dialog', { name: 'Nieuw bericht' })).toBeVisible();
    await expect(sheet(page)).toHaveCount(0);
  });

  test('holds the page still, which the back button then returns to', async ({ page }) => {
    await makeLong(page);
    await login(page);
    await page.goto('/notities');
    await show(page).tap();
    await menu(page).getByRole('link', { name: 'Meelezen' }).tap();
    await expect(title(page, 'Meelezen')).toBeVisible();
    await expect(menu(page)).toHaveCount(0);
    await scrollPageTo(page, 600);

    await show(page).tap();
    await expect(menu(page).getByRole('link', { name: 'Notities' })).toBeVisible();
    // On the menu, past its end, and on the strip of page above it.
    await wheelTo(page, menu(page).getByText('Uitloggen'));
    for (const y of [500, 20]) {
      await page.mouse.move(195, y);
      for (let i = 0; i < 4; i++) await page.mouse.wheel(0, 900);
    }
    expect(await scrollTop(page)).toBe(600);

    await page.goBack();
    await expect(menu(page)).toHaveCount(0);
    await expect(page).toHaveURL(/\/meelezen$/);
    expect(await scrollTop(page)).toBe(600);
    await page.mouse.wheel(0, 300);
    await expect.poll(() => scrollTop(page)).toBeGreaterThan(600);
  });

  test('can be scrolled to its end on a low screen', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 500 });
    await login(page);
    await page.goto('/notities');
    await show(page).tap();
    const last = menu(page).getByText('Uitloggen');
    await expect(last).not.toBeInViewport();
    await wheelTo(page, last);
  });

  test('stands beside the page once the screen turns wide enough', async ({ page }) => {
    await login(page);
    await makeLong(page);
    await page.goto('/notities');
    await show(page).tap();
    await expect(menu(page).getByRole('link', { name: 'Leeslijst' })).toBeVisible();
    await page.setViewportSize({ width: 1100, height: 700 });
    await expect(hide(page)).toBeVisible();
    await expect(sheet(page)).toHaveCount(0);
    await scrollPageTo(page, 300);
    expect(await scrollTop(page)).toBe(300);
  });

  test('the page scrolls with the document', async ({ page }) => {
    await login(page);
    await makeLong(page);
    await page.goto('/leeslijst');
    await expect(title(page, 'Nog te lezen')).toBeVisible();
    expect(await scrollMax(page)).toBeGreaterThan(1000);
    await scrollPageTo(page, 600);
    expect(await page.evaluate(() => window.scrollY)).toBe(600);
    await expect(page.locator('nldd-top-title-bar').getByText('Nog te lezen', { exact: true })).toBeInViewport();

    await page.reload();
    await expect(title(page, 'Nog te lezen')).toBeAttached();
    await expect.poll(() => scrollTop(page)).toBe(600);
  });
});

test('the status bars above the page do not stick to the window', async ({ page }) => {
  await login(page);
  const position = await page
    .getByTestId('beta-banner')
    .evaluate((el) => getComputedStyle(el).position);
  expect(position).toBe('static');
});
