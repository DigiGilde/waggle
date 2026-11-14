/**
 * E2E for pasting into the new-message composer. The unit tests stand a
 * textarea in for the editor; only the real one shows that a paste still
 * reaches the composer, and that Chromium names a clipboard image the way
 * `takePastedFiles` expects.
 */
import { expect, test } from './fixtures/stack';
import { login } from './fixtures/login';

// 1x1 transparent PNG (smallest valid PNG).
const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

test('a pasted screenshot is attached to the new message, pasted text is not', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await login(page);

  // The e2e backend has no Mattermost account, and without one the composer
  // shows its "koppel eerst een account" notice instead of the editor.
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
  // Nothing is parked on disk: the route answers, and keeps what was sent.
  const uploads: Buffer[] = [];
  await page.route('**/api/outgoing-files', async (route) => {
    uploads.push(route.request().postDataBuffer() ?? Buffer.alloc(0));
    await route.fulfill({
      status: 201,
      json: { ref: 'e2e-ref', name: 'screenshot.png', mime: 'image/png', size: 1 },
    });
  });

  await page.goto('/nog-te-doen');
  await page.keyboard.press('c');
  const dialog = page.locator('nldd-window');
  await expect(dialog).toContainText('Nieuw bericht');
  const editor = dialog.locator('[contenteditable="true"]').last();
  await editor.click();

  // Text on the clipboard still goes into the editor, and attaches nothing.
  await page.evaluate(() => navigator.clipboard.writeText('geplakte tekst'));
  await page.keyboard.press('ControlOrMeta+V');
  await expect(editor).toHaveText('geplakte tekst');
  expect(uploads).toHaveLength(0);

  // A screenshot on the clipboard is attached, and puts nothing in the text.
  await page.evaluate(async (base64) => {
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    const png = new Blob([bytes], { type: 'image/png' });
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
  }, PNG_BASE64);
  await page.keyboard.press('ControlOrMeta+V');

  await expect(
    dialog.getByRole('button', {
      name: /^Verwijder Screenshot \d{4}-\d{2}-\d{2} \d{2}-\d{2}-\d{2}\.png$/,
    }),
  ).toBeVisible();
  await expect(editor).toHaveText('geplakte tekst');

  expect(uploads).toHaveLength(1);
  const body = uploads[0].toString('latin1');
  expect(body).toMatch(/filename="Screenshot \d{4}-\d{2}-\d{2} \d{2}-\d{2}-\d{2}\.png"/);
  expect(body).toContain('Content-Type: image/png');
});
