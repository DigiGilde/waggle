import { expect, test } from './fixtures/stack';
import { login } from './fixtures/login';

/**
 * The wordmark is page content: it scrolls away like everything else. On wide
 * screens the Menu button is fixed instead, so it stays reachable - and being
 * out of flow, its presence can never move the page.
 *
 * The MmStatusBanner (rendered before RouterView in App.vue) is deliberately
 * NOT sticky either - it scrolls away with the document.
 */

test.describe('TopNav', () => {
  test.use({ viewport: { width: 1280, height: 300 } });

  for (const route of ['/', '/leeslijst']) {
    test(`the wordmark scrolls away and the Menu button stays on ${route}`, async ({ page }) => {
      await login(page);
      await page.goto(route);

      const wordmark = page.getByRole('link', { name: 'Waggle, naar de inbox' });
      const menu = page.getByRole('button', { name: 'Menu', exact: true });
      await expect(wordmark).toBeVisible();
      await expect(menu).toBeVisible();

      const titleBefore = await page
        .getByRole('heading', { level: 1 })
        .evaluate((el) => el.getBoundingClientRect().top + window.scrollY);
      const menuTopBefore = await menu.evaluate((el) => el.getBoundingClientRect().top);

      // No Mattermost account in e2e, so every list is empty and the page has
      // nothing to scroll. Give it something to scroll past.
      await page.evaluate(() => {
        const spacer = document.createElement('div');
        spacer.style.height = '2000px';
        document.querySelector('main')?.append(spacer);
      });
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));

      // The wordmark scrolled off; the button climbed to its resting offset as
      // the banners left, and holds there however far the page goes.
      expect(await wordmark.evaluate((el) => el.getBoundingClientRect().bottom)).toBeLessThan(0);
      const menuTopAfter = await menu.evaluate((el) => el.getBoundingClientRect().top);
      expect(menuTopAfter).toBeGreaterThan(0);
      expect(menuTopAfter).toBeLessThanOrEqual(menuTopBefore);

      await page.evaluate(() => window.scrollBy(0, 200));
      expect(await menu.evaluate((el) => el.getBoundingClientRect().top)).toBe(menuTopAfter);

      // Nothing moved: the page title sits where it always did.
      const titleAfter = await page
        .getByRole('heading', { level: 1 })
        .evaluate((el) => el.getBoundingClientRect().top + window.scrollY);
      expect(titleAfter).toBe(titleBefore);

      // And the menu still opens from it.
      await menu.click();
      await expect(page.getByRole('menuitem', { name: 'Leeslijst' })).toBeVisible();
    });
  }

  test('the Menu button clears a status banner instead of covering it', async ({ page }) => {
    await login(page);
    await page.goto('/');

    const banners = page.locator('[role="status"]');
    if ((await banners.count()) === 0) return; // no banner in this environment

    const bannerBottom = await banners
      .first()
      .evaluate((el) => el.getBoundingClientRect().bottom);
    const menuTop = await page
      .getByRole('button', { name: 'Menu', exact: true })
      .evaluate((el) => el.getBoundingClientRect().top);

    expect(menuTop).toBeGreaterThanOrEqual(bannerBottom);
  });

  test('MmStatusBanner is not sticky (scrolls with document)', async ({ page }) => {
    await login(page);
    await page.goto('/');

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
