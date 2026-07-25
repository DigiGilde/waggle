import { expect, test } from '@playwright/test';

import { login } from './fixtures/login';

/**
 * WCAG 2.1.4 regression: the single-key "/" search shortcut must respect the
 * focus exemption even inside an NLDD web component's shadow DOM. A keydown from
 * an <nldd-text-field>'s shadow <input> retargets e.target to the host, so the
 * old guard (which read e.target) let "/" open the search overlay mid-typing.
 * The shared isEditableTarget reads composedPath()[0] and fixes it.
 *
 * Only a real browser retargets e.target, so happy-dom unit tests cannot cover
 * this - this spec is the guard.
 */
test('typing "/" in the Mattermost token field does not open search', async ({ page }) => {
  await login(page);
  await page.goto('/instellingen');

  // The token field is an <nldd-text-field> whose real control is a shadow
  // <input type="password">. Playwright pierces the open shadow root.
  const tokenInput = page.locator('input[type="password"]').first();
  await tokenInput.click();

  const url = 'https://mm.example/team/x'; // contains several '/'
  await tokenInput.pressSequentially(url, { delay: 10 });

  // The search overlay (role="search") must not have opened...
  await expect(page.locator('[role="search"]')).toHaveCount(0);
  // ...and every '/' actually landed in the field (none swallowed by the shortcut).
  await expect(tokenInput).toHaveValue(url);
});
