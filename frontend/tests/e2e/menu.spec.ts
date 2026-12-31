import type { Page } from '@playwright/test';

import { login } from './fixtures/login';
import {
  mainPage,
  menu,
  scrollMax,
  scrollPageTo,
  scrollPageToEnd,
  scrollTop,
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
    await expect(title(page, 'Nog te doen')).toBeVisible();
    await expect(page).toHaveTitle('Nog te doen - Waggle');
    // Survives client-side navigation, dies on a full reload.
    await page.evaluate(() => { (window as unknown as { __spa: boolean }).__spa = true; });

    const item = menu(page).getByRole('link', { name: 'Leeslijst' });
    await item.click();
    await expect(page).toHaveURL(/\/leeslijst$/);
    await expect(title(page, 'Leeslijst')).toBeFocused();
    await expect(title(page, 'Leeslijst')).toHaveCSS('outline-style', 'none');
    await expect(page).toHaveTitle('Leeslijst - Waggle');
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
    await expect(title(page, 'Nog te doen')).toBeVisible();
  });

  test('stays where it is while the page scrolls, also with the keyboard right after a load', async ({ page }) => {
    await login(page);
    await makeLong(page);
    await page.goto('/leeslijst');
    await expect(title(page, 'Leeslijst')).toBeVisible();
    const item = menu(page).getByRole('link', { name: 'Leeslijst' });
    const before = await item.boundingBox();

    await page.keyboard.press('PageDown');
    await expect.poll(() => scrollTop(page)).toBeGreaterThan(200);
    await scrollPageToEnd(page);
    await expect(title(page, 'Leeslijst')).not.toBeInViewport();
    expect(await item.boundingBox()).toEqual(before);
  });

  test('back and a reload return to where the page was left', async ({ page }) => {
    await login(page);
    await makeLong(page);
    await page.goto('/leeslijst');
    await expect(title(page, 'Leeslijst')).toBeVisible();
    await scrollPageTo(page, 700);

    await menu(page).getByRole('link', { name: 'Notities' }).click();
    await expect(title(page, 'Notities')).toBeVisible();
    expect(await scrollTop(page)).toBe(0);
    await page.goBack();
    await expect(title(page, 'Leeslijst')).toBeVisible();
    await expect.poll(() => scrollTop(page)).toBe(700);

    await page.reload();
    await expect(title(page, 'Leeslijst')).toBeAttached();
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
    await expect(page.getByRole('button', { name: 'Menu', exact: true })).toHaveCount(0);

    await menu(page).getByRole('link', { name: 'Notities' }).focus();
    await page.setViewportSize({ width: 968, height: 800 });
    await expect(menu(page).getByRole('link', { name: 'Nog te doen' })).toBeHidden();
    await expect(title(page, 'Nog te doen')).toBeVisible();
    await expect(title(page, 'Nog te doen')).toBeFocused();
    await expect(page.getByRole('button', { name: 'Menu', exact: true })).toBeVisible();
  });

  test('the search row stays against the bar of the page, and gives its focus back', async ({ page }) => {
    await login(page);
    await page.goto('/leeslijst');
    // Inside the list: the row sticks no longer than its list lasts.
    await page.addStyleTag({ content: '[role="search"] + * { margin-bottom: 3000px; }' });
    const search = page.getByRole('button', { name: /^Zoeken/ });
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

  test('is a page of its own, one step above every other page', async ({ page }) => {
    await login(page);
    await page.getByRole('button', { name: 'Menu', exact: true }).tap();
    await expect(page).toHaveURL(/\/menu$/);
    await expect(title(page, 'Menu')).toBeFocused();
    await expect(page).toHaveTitle('Menu - Waggle');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

    await menu(page).getByRole('link', { name: 'Notities' }).tap();
    await expect(page).toHaveURL(/\/notities$/);
    await expect(title(page, 'Notities')).toBeVisible();
    await expect(menu(page)).toBeHidden();

    await page.getByRole('button', { name: 'Menu', exact: true }).tap();
    await expect(page).toHaveURL(/\/menu$/);
    // A step back, not a new page: one more leads to where the reader began.
    await page.goBack();
    await expect(title(page, 'Nog te doen')).toBeVisible();
  });

  test('gives way to the page it was opened from when the screen turns wide enough', async ({ page }) => {
    await login(page);
    await page.getByRole('button', { name: 'Menu', exact: true }).tap();
    await expect(title(page, 'Menu')).toBeAttached();
    await page.setViewportSize({ width: 1100, height: 700 });
    await expect(title(page, 'Nog te doen')).toBeVisible();
    await expect(menu(page).getByRole('link', { name: 'Nog te doen' })).toHaveAttribute('aria-current', 'page');
  });

  test('opens Postvak instead when it was not opened from a page', async ({ page }) => {
    await login(page);
    await page.goto('/menu');
    await expect(title(page, 'Menu')).toBeAttached();
    await page.setViewportSize({ width: 1100, height: 700 });
    await expect(page).toHaveURL(/\/$/);
    await expect(title(page, 'Postvak')).toBeVisible();
    await expect(menu(page).getByRole('link', { name: 'Postvak', exact: true })).toBeVisible();
  });

  test('the page scrolls with the document, and a long one still comes back', async ({ page }) => {
    await login(page);
    await makeLong(page);
    await page.goto('/leeslijst');
    await expect(title(page, 'Leeslijst')).toBeVisible();
    expect(await scrollMax(page)).toBeGreaterThan(1000);
    await scrollPageTo(page, 600);
    expect(await page.evaluate(() => window.scrollY)).toBe(600);
    // The bar now has the title, with an icon for the way back.
    await expect(page.locator('nldd-top-title-bar').getByText('Leeslijst', { exact: true })).toBeInViewport();

    await page.getByRole('button', { name: 'Menu', exact: true }).tap();
    await expect(title(page, 'Menu')).toBeAttached();
    await page.goBack();
    await expect(title(page, 'Leeslijst')).toBeAttached();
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
