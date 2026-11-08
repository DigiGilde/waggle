import { expect, test } from './fixtures/stack';
import { login } from './fixtures/login';

const SYNTHETIC_EMAIL = 'dev@waggle.local';

/**
 * E2e for the account-delete UI flow. The DELETE /api/me request is mocked
 * so this spec does NOT actually wipe the synthetic dev-user; backend tests
 * (test_me_delete.py) cover the real cascade.
 *
 * NLDD selector notes (see project CLAUDE.md):
 *   - nldd-text-field/nldd-checkbox-field render a native input inside their
 *     shadow DOM. Pierce with a chained locator (`.locator('input')`).
 *   - the dialog is Modal.vue on nldd-window, a native <dialog> opened with
 *     showModal(); toBeVisible() against the host can be flaky, so we assert
 *     via internal content (modal title, role="alert").
 */
test.describe('Account verwijderen', () => {
  test('settings toont de verwijder-sectie', async ({ page }) => {
    await login(page);
    await page.goto('/instellingen');

    await expect(page.locator('#sec-delete')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Account verwijderen' })).toBeVisible();
  });

  test('verwijder-knop is disabled tot alle bevestigingen kloppen', async ({ page }) => {
    await login(page);
    await page.goto('/instellingen');

    await page.getByRole('button', { name: 'Account verwijderen' }).click();

    await expect(page.getByRole('heading', { name: 'Weet je het zeker?' })).toBeVisible();

    const submit = page.locator('nldd-button[appearance="destructive"]').last();
    await expect(submit).toHaveAttribute('disabled', /.*/);

    // Tick the two consent checkboxes via the host nldd-checkbox-field's
    // inner native checkbox.
    const consents = page.locator('nldd-window nldd-checkbox-field');
    await consents.nth(0).locator('input[type="checkbox"]').check();
    await consents.nth(1).locator('input[type="checkbox"]').check();
    await expect(submit).toHaveAttribute('disabled', /.*/);

    const emailInput = page.locator('#confirm-email').locator('input');
    await emailInput.fill('not-the-right@example.com');
    await expect(submit).toHaveAttribute('disabled', /.*/);

    // On blur the field says why, instead of leaving the button silently
    // disabled. The error text is display:none until form-field marks it.
    await emailInput.blur();
    await expect(page.locator('#confirm-email-error')).toBeVisible();

    await emailInput.fill(SYNTHETIC_EMAIL.toUpperCase());
    await expect(page.locator('#confirm-email-error')).toBeHidden();
    await expect(submit).not.toHaveAttribute('disabled', /.*/);
  });

  test('succesvol verwijderen redirect naar logout-url', async ({ page }) => {
    await page.route('**/api/me', async (route) => {
      if (route.request().method() === 'DELETE') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            account_deleted: true,
            logout_url: '/account-verwijderd',
          }),
        });
      } else {
        await route.continue();
      }
    });

    await login(page);
    await page.goto('/instellingen');
    await page.getByRole('button', { name: 'Account verwijderen' }).click();

    await expect(page.getByRole('heading', { name: 'Weet je het zeker?' })).toBeVisible();

    const consents = page.locator('nldd-window nldd-checkbox-field');
    await consents.nth(0).locator('input[type="checkbox"]').check();
    await consents.nth(1).locator('input[type="checkbox"]').check();
    await page.locator('#confirm-email').locator('input').fill(SYNTHETIC_EMAIL);

    await page.locator('nldd-button[appearance="destructive"]').last().click();

    await page.waitForURL('**/account-verwijderd', { timeout: 5000 });
    await expect(page.getByRole('heading', { name: 'Account verwijderd' })).toBeVisible();
  });

  test('annuleren sluit het modal zonder de account aan te raken', async ({ page }) => {
    await login(page);
    await page.goto('/instellingen');
    await page.getByRole('button', { name: 'Account verwijderen' }).click();

    const modalTitle = page.getByRole('heading', { name: 'Weet je het zeker?' });
    await expect(modalTitle).toBeVisible();

    await page
      .locator('nldd-window')
      .getByRole('button', { name: 'Account houden' })
      .click();
    await expect(modalTitle).toHaveCount(0);
    await expect(page.locator('#sec-delete')).toBeVisible();
  });
});
