import { expect, test } from './fixtures/stack';
import { login } from './fixtures/login';

/**
 * The header row - wordmark and Menu button - is page content: it scrolls
 * away like everything else, at every width.
 *
 * The status bars above it (rendered before RouterView in App.vue) are
 * deliberately NOT sticky either - they scroll away with the document.
 */

test.describe('TopNav', () => {
  test.use({ viewport: { width: 1280, height: 300 } });

  for (const route of ['/', '/leeslijst']) {
    test(`the wordmark and the Menu button scroll away on ${route}`, async ({ page }) => {
      await login(page);
      await page.goto(route);

      const wordmark = page.getByRole('link', { name: 'Waggle, naar Postvak' });
      const menu = page.getByRole('button', { name: 'Menu', exact: true });
      await expect(wordmark).toBeVisible();
      await expect(menu).toBeVisible();

      const titleBefore = await page
        .getByRole('heading', { level: 1 })
        .evaluate((el) => el.getBoundingClientRect().top + window.scrollY);

      // No Mattermost account in e2e, so every list is empty and the page has
      // nothing to scroll. Give it something to scroll past.
      await page.evaluate(() => {
        const spacer = document.createElement('div');
        spacer.style.height = '2000px';
        document.querySelector('nldd-page')?.append(spacer);
      });
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));

      expect(await wordmark.evaluate((el) => el.getBoundingClientRect().bottom)).toBeLessThan(0);
      expect(await menu.evaluate((el) => el.getBoundingClientRect().bottom)).toBeLessThan(0);

      // Nothing moved: the page title sits where it always did.
      const titleAfter = await page
        .getByRole('heading', { level: 1 })
        .evaluate((el) => el.getBoundingClientRect().top + window.scrollY);
      expect(titleAfter).toBe(titleBefore);

      // Back at the top, the menu opens as before.
      await page.evaluate(() => window.scrollTo(0, 0));
      await menu.click();
      await expect(page.getByRole('menuitem', { name: 'Leeslijst' })).toBeVisible();
    });
  }

  test('Space on a link item in the menu navigates, as on an action item', async ({ page }) => {
    await login(page);
    await page.goto('/');

    await page.getByRole('button', { name: 'Menu', exact: true }).click();
    const item = page.getByRole('menuitem', { name: 'Leeslijst' });
    await expect(item).toBeVisible();
    await item.focus();
    await page.keyboard.press('Space');

    await expect(page).toHaveURL(/\/leeslijst$/);
  });

  test('the beta bar is not sticky (scrolls with document)', async ({ page }) => {
    await login(page);
    await page.goto('/nog-te-doen');

    const position = await page
      .getByTestId('beta-banner')
      .evaluate((el) => getComputedStyle(el).position);
    expect(position).not.toBe('sticky');
    expect(position).not.toBe('fixed');
  });
});
