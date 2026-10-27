import { expect, test } from './fixtures/stack';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { login } from './fixtures/login';

test('keyboard-only import wizard completes a merge without mouse', async ({ page }) => {
  await login(page);
  await page.goto('/instellingen');

  // Scroll to Mijn data section.
  await page.getByRole('heading', { name: 'Mijn data' }).scrollIntoViewIfNeeded();

  // Build a small temporary plain bundle.
  const bundle = {
    format_version: 1,
    exported_at: new Date().toISOString(),
    data: {
      cards: [],
      settings: {
        // Differs from backend default (300, 'system') so settings_diff is
        // non-empty -> isEmpty=false -> "Importeer" button renders.
        sync_interval_seconds: 600,
        theme: 'dark',
        open_links_in_desktop_app: false,
      },
    },
  };
  const tmpFile = path.join(os.tmpdir(), `waggle-e2e-bundle-${process.pid}.json`);
  await fs.writeFile(tmpFile, JSON.stringify(bundle));

  try {
    // Step 1: Upload file (file inputs are not focusable via Tab in most browsers,
    // but setInputFiles works for keyboard-focused flows too).
    const fileInput = page.getByLabel('Exportbestand', { exact: true });
    await fileInput.setInputFiles(tmpFile);

    // Select "Samenvoegen" radio via keyboard.
    const mergeRadio = page.getByRole('radio', { name: /samenvoegen/i });
    await mergeRadio.press('Space');
    await expect(mergeRadio).toBeChecked();

    // Press "Start import" via keyboard.
    const nextBtn = page.getByRole('button', { name: /start import/i }).first();
    await nextBtn.press('Enter');

    // Step 2: Preview should load. The "Importeer" button lives on this
    // same preview step (no intermediate step), so go directly to Importeer.
    await expect(page.getByRole('status').filter({ hasText: /voorvertoning geladen/i })).toBeVisible();

    // The checkbox column's header is named for a screen reader and takes no room.
    const applyHeader = page.getByRole('columnheader', { name: 'Toepassen' });
    await expect(applyHeader).toHaveCount(1);
    const hidden = await applyHeader.locator('nldd-visually-hidden').boundingBox();
    expect(hidden!.width).toBeLessThanOrEqual(1);
    expect(hidden!.height).toBeLessThanOrEqual(1);

    const importBtn = page.getByRole('button', { name: /importeer/i });
    await expect(importBtn).toBeVisible();
    await importBtn.press('Enter');

    // After successful import the wizard shows the done-step with the
    // "Import voltooid" status banner.
    await expect(page.getByRole('status').filter({ hasText: /import voltooid/i })).toBeVisible({
      timeout: 5000,
    });
  } finally {
    await fs.unlink(tmpFile).catch(() => undefined);
  }
});
