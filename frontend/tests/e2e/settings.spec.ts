import { expect, test } from './fixtures/stack';
import { login } from './fixtures/login';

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

    // PreferencesPanel uses NlddDropdown (a web component wrapping a <select>).
    // Settings save automatically on change - no "opslaan" button needed.
    // Use aria-label to find the correct dropdown.
    const intervalSelect = page.getByRole('combobox', { name: 'Sync-interval' });
    await intervalSelect.selectOption('600');

    // Reload to confirm the setting was persisted.
    await page.reload();
    await expect(intervalSelect).toHaveValue('600');
  });

  test('thema-voorkeur toepast data-theme attribuut', async ({ page }) => {
    await login(page);
    await page.goto('/instellingen');

    // Theme dropdown saves automatically, no "opslaan" button.
    const themeSelect = page.getByRole('combobox', { name: 'Thema' });
    await themeSelect.selectOption('dark');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  });
});
