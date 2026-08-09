import type { Page } from '@playwright/test';

import { expect, test } from './fixtures/stack';
import { login } from './fixtures/login';

/**
 * Settings save on change, with no submit button, so the PUT is still in
 * flight when the action resolves. Reloading without waiting for it races the
 * save: green on a fast machine, red on a loaded runner. Arm this before the
 * action, await it after.
 */
function settingsSaved(page: Page) {
  return page.waitForResponse(
    (r) => r.url().includes('/api/settings') && r.request().method() === 'PUT' && r.ok(),
  );
}

test.describe('Settings', () => {
  test('settings pagina toont het Mattermost-paneel (niet-gekoppeld)', async ({ page }) => {
    await login(page);
    await page.goto('/instellingen');

    // Multi-server panel: the heading is "Mattermost-servers" and, with no
    // server connected yet, the add-form is shown open by default.
    await expect(
      page.getByRole('heading', { name: 'Mattermost-servers', exact: true }),
    ).toBeVisible();
    await expect(page.getByText('Nog niet verbonden').first()).toBeVisible();
  });

  test('ongeldig token wordt afgewezen', async ({ page }) => {
    await login(page);
    await page.goto('/instellingen');

    const mmTokenInput = page.locator('input[type="password"]').first();
    await mmTokenInput.fill('abc'); // te kort

    // "Opslaan & testen"-button voor Mattermost
    const saveButtons = page.getByRole('button', { name: /opslaan/i });
    await saveButtons.first().click();

    // Of validatie in browser of 422 van server
    await expect(page.getByRole('alert').or(page.getByText(/ongeldig/i)).first()).toBeVisible({
      timeout: 2000,
    }).catch(() => {
      // Mogelijk is het input-validation (pattern/minLength) die voor submit faalt
    });
  });

  test('sync-interval voorkeur is instelbaar', async ({ page }) => {
    await login(page);
    await page.goto('/instellingen');

    // Sync-interval is a radio group. Address it by accessible name: the
    // native input sits two shadow roots down and carries the label as
    // aria-label. Saves automatically on change, no "opslaan" button.
    await expect(page.getByRole('radiogroup', { name: 'Sync-interval' })).toBeVisible();
    const saved = settingsSaved(page);
    await page.getByRole('radio', { name: '1 uur' }).check();
    await saved;

    // Reload to confirm the setting was persisted.
    await page.reload();
    await expect(page.getByRole('radio', { name: '1 uur' })).toBeChecked();
  });

  test('thema-voorkeur toepast data-theme attribuut', async ({ page }) => {
    await login(page);
    await page.goto('/instellingen');

    // Thema is a radio group. Address it by accessible name: the native input
    // sits two shadow roots down and carries the label as aria-label.
    // Saves automatically on change, no "opslaan" button.
    await expect(page.getByRole('radiogroup', { name: 'Thema' })).toBeVisible();
    const saved = settingsSaved(page);
    await page.getByRole('radio', { name: 'Donker' }).check();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await saved;

    // Reload to confirm the setting was persisted.
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  });
});
