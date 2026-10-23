import { expect, test } from './fixtures/stack';

test.describe('Dev-login button', () => {
  test('primary Inloggen button and dev button are both visible on login page', async ({
    page,
  }) => {
    await page.goto('/inloggen');
    await page.waitForLoadState('networkidle');

    const primaryBtn = page.locator('nldd-button[appearance="primary"]');
    await expect(primaryBtn).toBeVisible();

    // WAGGLE_DEV_SYNTHETIC_AUTH=1 in start-stack.sh makes GET /api/config
    // return dev_login_available=true, so the secondary button renders.
    // NLDD's `text` attribute is a Lit property and not reflected to the DOM;
    // we locate the dev button by its variant attribute.
    const devBtn = page.locator('nldd-button[appearance="secondary"]');
    await expect(devBtn).toBeVisible();
  });

  test('clicking dev button authenticates and navigates away from login', async ({ page }) => {
    await page.goto('/inloggen');
    await page.waitForLoadState('networkidle');

    const devBtn = page.locator('nldd-button[appearance="secondary"]');
    await expect(devBtn).toBeVisible();

    await devBtn.click();

    // After POST /api/auth/login (no body) the frontend navigates to /.
    // The router guard may redirect to /welkom for a fresh user without terms.
    await page.waitForURL((url) => !url.pathname.includes('/inloggen'), { timeout: 10_000 });

    // Confirm the user is authenticated by hitting /api/auth/me.
    const resp = await page.request.get('/api/auth/me');
    expect(resp.ok()).toBe(true);
    const body = await resp.json();
    expect(body.authenticated).toBe(true);
  });
});
