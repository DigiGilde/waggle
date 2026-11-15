import type { Page } from '@playwright/test';

import { expect, test } from './fixtures/stack';
import { login } from './fixtures/login';

/**
 * Offline, a page whose chunk was never loaded cannot open. The app has to
 * stay where it is and say why, not reload into the browser's own error page
 * or send the user to /inloggen. A server error is no reason to log in
 * either, but it must stay visible.
 */

async function openFromMenu(page: Page, name: string) {
  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await page.getByRole('menuitem', { name }).click();
  // NLDD closes the menu only after the chosen item blinks; a Menu click before
  // that closes the still-open menu instead of opening it.
  await expect(page.getByRole('menuitem', { name })).toBeHidden();
}

const heading = (page: Page, name: string) => page.getByRole('heading', { level: 1, name });

test.beforeEach(async ({ page }) => {
  // Puts the Login chunk in the HTTP cache (assets are immutable), so an
  // offline redirect to /inloggen would succeed instead of failing to load.
  await page.goto('/inloggen');
  await login(page);
  await expect(heading(page, 'Nog te doen')).toBeVisible();
});

test('offline, an unvisited page keeps the current one and opens once online', async ({ page, context }) => {
  let reloaded = false;
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame()) reloaded = true;
  });

  await context.setOffline(true);
  await openFromMenu(page, 'Instellingen');

  const notice = page.locator('nldd-notification[text^="Geen verbinding"]');
  await expect(notice).toHaveCount(1);
  expect(new URL(page.url()).pathname).toBe('/nog-te-doen');
  await expect(heading(page, 'Nog te doen')).toBeVisible();
  expect(reloaded).toBe(false);

  await context.setOffline(false);
  await expect(notice).toHaveCount(0);
  await openFromMenu(page, 'Instellingen');

  await expect(page).toHaveURL(/\/instellingen$/);
  await expect(heading(page, 'Instellingen')).toBeVisible();
});

test('offline, a page visited before still opens', async ({ page, context }) => {
  await openFromMenu(page, 'Instellingen');
  await expect(heading(page, 'Instellingen')).toBeVisible();
  await openFromMenu(page, 'Nog te doen');
  await expect(heading(page, 'Nog te doen')).toBeVisible();

  await context.setOffline(true);
  await openFromMenu(page, 'Instellingen');

  await expect(page).toHaveURL(/\/instellingen$/);
  await expect(heading(page, 'Instellingen')).toBeVisible();
});

test('a server error on the session check opens the page and shows the outage', async ({ page }) => {
  await page.route('**/api/auth/me', (route) =>
    route.fulfill({ status: 503, contentType: 'application/json', body: '{"detail":"Service Unavailable"}' }),
  );

  await openFromMenu(page, 'Instellingen');

  await expect(page).toHaveURL(/\/instellingen$/);
  await expect(page.getByTestId('backend-status-banner')).toHaveAttribute(
    'text',
    'Storing: Waggle is tijdelijk niet bereikbaar',
  );
});
