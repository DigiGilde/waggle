/**
 * Test 5: The "Importeer" button in replace-mode preview step is gated on the
 * exact text "VERVANG ALLES" being typed into the confirmation input.
 *
 * Assertions:
 * - Button starts disabled (aria-disabled="true" or :disabled).
 * - Typing "VERVANG" (partial) keeps it disabled.
 * - Completing to "VERVANG ALLES" enables it.
 * - Adding extra characters disables it again.
 */
import { expect, test } from './fixtures/stack';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { login } from './fixtures/login';

test('replace-confirm input gates the Importeer button with exact text match', async ({ page }) => {
  const bundle = {
    format_version: 1,
    exported_at: new Date().toISOString(),
    encrypted: false,
    data: {
      cards: [],
      settings: {
        // sync_interval differs from backend default (300); this populates
        // settings_diff so isEmpty=false and the replace-confirm gate UI renders.
        sync_interval_seconds: 600,
        theme: 'dark',
        open_links_in_desktop_app: false,
      },
      outgoing_posts: [],
    },
  };
  const tmpFile = path.join(os.tmpdir(), `waggle-e2e-replace-${process.pid}.json`);
  await fs.writeFile(tmpFile, JSON.stringify(bundle));

  try {
    await login(page);
    await page.goto('/instellingen');
    await page.getByRole('heading', { name: 'Mijn data' }).scrollIntoViewIfNeeded();

    // Upload bundle and select "Vervang alles".
    const fileInput = page.getByLabel(/bestand selecteren/i);
    await fileInput.setInputFiles(tmpFile);

    const replaceRadio = page.getByRole('radio', { name: /vervang alles/i });
    await replaceRadio.check();
    await expect(replaceRadio).toBeChecked();

    // Step 1 -> Step 2 (preview + confirm in one step).
    await page.getByRole('button', { name: /start import/i }).first().click();
    await expect(page.getByRole('status').filter({ hasText: /voorvertoning geladen/i })).toBeVisible({
      timeout: 10_000,
    });

    // Confirm input and Importeer button are now on step 2 (preview).
    // <nldd-text-field id="replace-confirm-input"> wraps a native <input>
    // inside its shadow DOM. Playwright cannot fill a custom-element host
    // directly, so target the inner input via the chained locator.
    const confirmInput = page.locator('#replace-confirm-input').locator('input');
    await expect(confirmInput).toBeVisible();

    // The button uses NlddButton with disabled prop -> check native disabled attribute.
    const importBtn = page.getByRole('button', { name: /importeer/i });
    await expect(importBtn).toBeVisible();

    // Initially disabled (empty field).
    await expect(importBtn).toBeDisabled();

    // Partial: "VERVANG"
    await confirmInput.fill('VERVANG');
    await expect(importBtn).toBeDisabled();

    // Exact match: "VERVANG ALLES"
    await confirmInput.fill('VERVANG ALLES');
    await expect(importBtn).toBeEnabled();

    // Overshoot: "VERVANG ALLES " (trailing space) - must be disabled again.
    await confirmInput.fill('VERVANG ALLES ');
    await expect(importBtn).toBeDisabled();

    // Restore exact match to confirm the check is live.
    await confirmInput.fill('VERVANG ALLES');
    await expect(importBtn).toBeEnabled();
  } finally {
    await fs.unlink(tmpFile).catch(() => undefined);
  }
});
