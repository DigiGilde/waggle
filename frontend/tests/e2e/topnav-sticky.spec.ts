import { expect, test } from '@playwright/test';
import { login } from './fixtures/login';

/**
 * TopNav sticky-on-scroll tests for / and /leeslijst.
 *
 * Strategy: shrink the viewport height so even minimal content pushes the
 * page past one screen. Scroll to bottom, assert the nav header is still
 * pinned at top:0 of the viewport. The sticky layer is the skip-link wrapper
 * PageShell puts around TopNav; a sticky child would be clamped by it.
 *
 * The MmStatusBanner (rendered before RouterView in App.vue) is deliberately
 * NOT sticky - we verify it has position !== "sticky" via computed style.
 */

test.describe('TopNav sticky', () => {
  test.use({ viewport: { width: 1280, height: 300 } });

  test('nav header stays pinned after scrolling on /', async ({ page }) => {
    await login(page);
    await page.goto('/');

    const header = page.locator('header').first();
    await expect(header).toBeVisible();

    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await page.waitForTimeout(100);

    const { top, position } = await header.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      const layer = el.closest('nldd-skip-link') ?? el;
      return { top: rect.top, position: getComputedStyle(layer).position };
    });

    expect(position).toBe('sticky');
    expect(top).toBe(0);
  });

  test('nav header stays pinned after scrolling on /leeslijst', async ({ page }) => {
    await login(page);
    await page.goto('/leeslijst');

    const header = page.locator('header').first();
    await expect(header).toBeVisible();

    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await page.waitForTimeout(100);

    const { top, position } = await header.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      const layer = el.closest('nldd-skip-link') ?? el;
      return { top: rect.top, position: getComputedStyle(layer).position };
    });

    expect(position).toBe('sticky');
    expect(top).toBe(0);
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
