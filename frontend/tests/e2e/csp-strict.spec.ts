import { test, expect } from '@playwright/test';
import { login } from './fixtures/login';

// Smoke-check that no CSP `style-src` violation fires while exercising the
// app under a strict policy. We inject the CSP via page.route so it is
// present from the very first byte of the HTML document (a meta-tag injected
// via addInitScript arrives too late for the parser to enforce it against
// inline styles that are part of the initial render). Any inline-style
// attribute rendered by Vue templates would log a `Refused to apply inline
// style` console error.
test('no CSP style-src violations on key flows', async ({ page }) => {
  const violations: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error' && /Refused to apply inline style/i.test(msg.text())) {
      violations.push(msg.text());
    }
  });

  // Intercept the HTML document to inject a strict Content-Security-Policy
  // header before Playwright processes any response. This ensures the browser
  // enforces the policy from the first render frame.
  //
  // style-src 'self' - no inline styles allowed
  // script-src 'self' 'unsafe-eval' - unsafe-eval needed for Vite dev bundle
  await page.route('**/*', async (route) => {
    const response = await route.fetch();
    const contentType = response.headers()['content-type'] ?? '';

    if (contentType.includes('text/html')) {
      await route.fulfill({
        response,
        headers: {
          ...response.headers(),
          'Content-Security-Policy':
            "default-src 'self'; style-src 'self'; script-src 'self' 'unsafe-eval'",
        },
      });
    } else {
      await route.continue();
    }
  });

  await login(page);
  await page.waitForLoadState('networkidle');

  // Navigate through the main views.
  await page.goto('/leeslijst');
  await page.waitForLoadState('networkidle');
  await page.goto('/instellingen');
  await page.waitForLoadState('networkidle');

  expect(violations, `CSP violations:\n${violations.join('\n')}`).toEqual([]);
});
