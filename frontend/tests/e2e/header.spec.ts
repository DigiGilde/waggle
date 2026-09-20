import { expect, test } from './fixtures/stack';
import { login } from './fixtures/login';

test('header: labeled menu button navigates as SPA, wordmark links home', async ({ page }) => {
  await login(page);
  await page.goto('/nog-te-doen');
  await expect(page.getByRole('heading', { level: 1, name: 'Nog te doen' })).toBeVisible();
  await expect(page).toHaveTitle('Nog te doen - Waggle');

  // SPA marker: survives client-side navigation, dies on a full reload.
  await page.evaluate(() => { (window as unknown as { __spa: boolean }).__spa = true; });

  // exact: the dev corner button's label ("Dev-menu (...)") contains "Menu" too.
  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Leeslijst' }).click();
  await expect(page).toHaveURL(/\/leeslijst$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Leeslijst' })).toBeVisible();
  await expect(page).toHaveTitle('Leeslijst - Waggle');
  expect(await page.evaluate(() => (window as unknown as { __spa?: boolean }).__spa)).toBe(true);

  await page.getByRole('link', { name: 'Waggle, naar Postvak' }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Postvak' })).toBeVisible();
});

test('menu nav item opens in a new tab on ControlOrMeta-click', async ({ page, context }) => {
  await login(page);
  await page.goto('/nog-te-doen');
  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  const popupPromise = context.waitForEvent('page');
  await page.getByRole('menuitem', { name: 'Leeslijst' }).click({ modifiers: ['ControlOrMeta'] });
  const popup = await popupPromise;
  await popup.waitForLoadState();
  await expect(popup).toHaveURL(/\/leeslijst/);
});
