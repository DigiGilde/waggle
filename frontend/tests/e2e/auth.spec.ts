import { expect, test } from './fixtures/stack';

test.describe('Authenticatie', () => {
  test('onbeschermde route stuurt door naar login', async ({ page }) => {
    await page.goto('/nog-te-doen');
    await expect(page).toHaveURL(/\/inloggen$/);
    await expect(page.getByRole('heading', { name: 'Waggle' })).toBeVisible();
  });

  test('login-knop start OIDC-redirect', async ({ page }) => {
    await page.goto('/inloggen');

    // NLDD renders the button as a custom element; the inner <button> is in the
    // shadow DOM. Scope to the primary button: when WAGGLE_DEV_SYNTHETIC_AUTH is
    // on the page also renders a secondary "Inloggen als synthetic dev-user"
    // button, so a text match on /inloggen/i is ambiguous.
    const btn = page.locator('nldd-button[appearance="primary"]');
    await expect(btn).toBeVisible();

    // Intercept the navigation: window.location.href = '/api/auth/login' fires
    // a full-page GET. Capture the request and let the navigation fail gracefully
    // (the test env has no Keycloak configured so /api/auth/login returns 501).
    let capturedUrl = '';
    page.on('request', (req) => {
      if (req.url().includes('/api/auth/login') && req.method() === 'GET') {
        capturedUrl = req.url();
      }
    });

    await Promise.all([
      page.waitForNavigation({ waitUntil: 'commit', timeout: 10_000 }).catch(() => {
        // Navigation may fail when the backend returns a non-HTML status (501).
        // That is expected - we only care that it was initiated.
      }),
      btn.click(),
    ]);

    expect(capturedUrl).toContain('/api/auth/login');
  });

  // The following tests use the dev-only synthetic-auth fallback
  // (WAGGLE_DEV_SYNTHETIC_AUTH=1 in start-stack.sh). POST /api/auth/login
  // mints a synthetic-user cookie without a body when that flag is on.
  // We use page.request so the session cookie lands in the Playwright context.

  test('cookie is HttpOnly en niet via document.cookie bereikbaar', async ({ page, context }) => {
    // Mint a session via the dev-login endpoint. page.request shares the
    // browser context cookie jar so the Set-Cookie response lands in the browser.
    const res = await page.request.post('/api/auth/login');
    expect(res.ok()).toBe(true);

    await page.goto('/nog-te-doen');
    // Router guard may redirect to /welkom when terms not yet accepted.
    await page.waitForLoadState('networkidle');

    const cookies = await context.cookies();
    const session = cookies.find((c) => c.name === 'waggle_session');
    expect(session).toBeDefined();
    expect(session!.httpOnly).toBe(true);
    expect(session!.sameSite.toLowerCase()).toBe('lax');

    // document.cookie must NOT expose the HttpOnly session cookie.
    const domCookies = await page.evaluate(() => document.cookie);
    expect(domCookies).not.toContain('waggle_session');
  });

  test('uitloggen wist sessie en stuurt terug naar login', async ({ page }) => {
    // Mint a session via dev-login; page.request shares the cookie jar.
    const res = await page.request.post('/api/auth/login');
    expect(res.ok()).toBe(true);

    // Log out via the API endpoint directly. This avoids needing to navigate
    // to a page with the TopNav (the router guard may redirect to /welkom
    // for a fresh dev-user that has not accepted terms yet).
    const logoutRes = await page.request.post('/api/auth/logout');
    expect(logoutRes.ok()).toBe(true);

    // After logout, the session cookie should be cleared. Navigating to a
    // protected route must now redirect to /inloggen.
    await page.goto('/nog-te-doen');
    await expect(page).toHaveURL(/\/inloggen$/);

    // Navigating again confirms the redirect is persistent (not a one-shot).
    await page.goto('/leeslijst');
    await expect(page).toHaveURL(/\/inloggen$/);
  });
});
