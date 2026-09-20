import { expect, test } from './fixtures/stack';

test.describe('Security tests', () => {
  test('api vereist auth-cookie op alle protected endpoints', async ({ request }) => {
    const endpoints = [
      '/api/cards',
      '/api/accounts',
      '/api/settings',
      '/api/auth/me',
      '/api/sync/status',
    ];
    for (const ep of endpoints) {
      const r = await request.get(ep);
      expect(r.status(), `${ep} zonder auth moet 401 zijn`).toBe(401);
    }
  });

  test('muterende POST zonder Origin werkt; met verkeerde Origin 403', async ({ request }) => {
    // Zonder Origin-header: toegestaan (server-to-server/curl-aanroepen).
    const noOrigin = await request.post('/api/auth/login');
    expect([200, 429]).toContain(noOrigin.status()); // Niet 403.

    // Met expliciete wrong Origin: 403 vanuit CSRF-middleware.
    const wrongOrigin = await request.post('/api/auth/login', {
      headers: { Origin: 'http://evil.com' },
    });
    expect(wrongOrigin.status()).toBe(403);
  });

  test('health endpoint heeft geen auth nodig', async ({ request }) => {
    const r = await request.get('/api/health');
    expect(r.status()).toBe(200);
    const body = await r.json();
    expect(body.status).toBe('ok');
  });

  test('cookie kan niet via document.cookie worden uitgelezen', async ({ page }) => {
    // Mint a session via the dev-login fallback (WAGGLE_DEV_SYNTHETIC_AUTH=1).
    const loginRes = await page.request.post('/api/auth/login');
    expect(loginRes.ok()).toBe(true);

    await page.goto('/nog-te-doen');
    await page.waitForLoadState('networkidle');

    const cookieString = await page.evaluate(() => document.cookie);
    expect(cookieString).not.toContain('waggle_session');
  });

  test('X-Frame-Options / CSP op HTML-response', async ({ request }) => {
    const r = await request.get('/');
    expect(r.status()).toBe(200);
    const headers = r.headers();
    expect(headers['x-frame-options']?.toLowerCase()).toBe('deny');
    expect(headers['content-security-policy']).toContain("frame-ancestors 'none'");
    // blob: must be allowed so the composer can show a createObjectURL thumbnail.
    expect(headers['content-security-policy']).toContain('img-src');
    expect(headers['content-security-policy']).toContain('blob:');
    expect(headers['x-content-type-options']?.toLowerCase()).toBe('nosniff');
  });
});
