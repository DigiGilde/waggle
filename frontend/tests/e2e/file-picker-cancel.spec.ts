/**
 * E2E for cancelling the file picker inside a window. The unit test stubs
 * nldd-window; only the real one closes itself on a `cancel` that reaches its
 * dialog.
 */
import { expect, test } from './fixtures/stack';
import { login } from './fixtures/login';

test('cancelling the file picker leaves the new message open', async ({ page }) => {
  await login(page);

  // Without an account the composer shows a notice instead of the editor.
  await page.route('**/api/accounts', async (route) => {
    await route.fulfill({
      json: {
        accounts: [
          {
            id: 'acc-e2e',
            provider: 'mattermost',
            connected: true,
            base_url: 'https://mm.example.com',
            label: 'MM',
            status: 'ok',
            status_detail: null,
            username: 'me',
            last_verified_at: null,
          },
        ],
      },
    });
  });
  // Keep the autosaved concept out of the database this worker shares.
  await page.route('**/api/new-message-draft**', async (route) => {
    await route.fulfill({ json: { id: 'e2e-nmd', files: [] } });
  });

  await page.goto('/nog-te-doen');
  await page.keyboard.press('c');
  const composer = page.locator('nldd-window');
  await expect(composer).toContainText('Nieuw bericht');
  const editor = composer.locator('[contenteditable="true"]').last();
  await editor.click();
  await page.keyboard.type('nog niet klaar');

  // Playwright cannot press Cancel in the OS dialog, so fire what it fires.
  await composer
    .locator('input[type="file"]')
    .dispatchEvent('cancel', { bubbles: true, cancelable: false });
  // Closing is animated: give a window that is on its way out time to go.
  await page.waitForTimeout(500);
  const dialog = page.getByRole('dialog', { name: 'Nieuw bericht' });
  await expect(dialog).toBeVisible();
  await expect(editor).toHaveText('nog niet klaar');

  // Escape is the same event on the dialog itself, and still closes. The first
  // press only leaves the editor.
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
});
