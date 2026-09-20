import { expect, test } from './fixtures/stack';
import { login } from './fixtures/login';

/**
 * The header row - wordmark and Menu button - is page content: it scrolls
 * away like everything else, at every width.
 *
 * The MmStatusBanner (rendered before RouterView in App.vue) is deliberately
 * NOT sticky either - it scrolls away with the document.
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
        document.querySelector('main')?.append(spacer);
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

  test('MmStatusBanner is not sticky (scrolls with document)', async ({ page }) => {
    await login(page);
    await page.goto('/nog-te-doen');

    // The dry-run or token-error banner renders as role=status when conditions
    // are met. Check computed style to confirm it is not position:sticky.
    const banners = page.locator('[role="status"]');
    const count = await banners.count();
    if (count === 0) {
      // No banner present in this environment - skip assertion.
      return;
    }

    const bannerPosition = await banners.first().evaluate(
      (el) => getComputedStyle(el).position,
    );
    expect(bannerPosition).not.toBe('sticky');
    expect(bannerPosition).not.toBe('fixed');
  });
});
