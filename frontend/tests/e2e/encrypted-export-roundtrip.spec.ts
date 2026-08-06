import { expect, test } from './fixtures/stack';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { login } from './fixtures/login';

test('encrypted export roundtrip via UI produces valid AES-256-GCM bundle', async ({ page }) => {
  await login(page);
  await page.goto('/instellingen');

  // Scroll to "Mijn data" section.
  await page.getByRole('heading', { name: 'Mijn data' }).scrollIntoViewIfNeeded();

  // Tick the "Versleutel met herstelcode" checkbox.
  const encryptCheckbox = page.getByRole('checkbox', { name: /versleutel met herstelcode/i });
  await encryptCheckbox.check();
  await expect(encryptCheckbox).toBeChecked();

  // Click "Genereer & download" - the API call returns recovery_key, which opens the modal.
  const generateBtn = page.getByRole('button', { name: /genereer & download/i });
  await generateBtn.click();

  // Wait for RecoveryKeyModal to appear. It now uses the shared Modal, which
  // renders role="dialog" with the "Hier is je herstelcode" heading as its
  // accessible name; its content lives in the light DOM inside that dialog.
  const modal = page.getByRole('dialog', { name: /herstelcode/i });
  await expect(modal).toBeVisible({ timeout: 10_000 });

  // Read the recovery key from the <output> element.
  const keyOutput = modal.locator('output[aria-label*="Herstelcode"]');
  await expect(keyOutput).toBeVisible();
  const recoveryKey = (await keyOutput.textContent()) ?? '';
  expect(recoveryKey.trim().length).toBe(44); // URL-safe base64 of 32 bytes

  // Tick the confirmation before touching the copy button: handleCopy() also
  // ticks it, from the continuation of an async clipboard write. Clicking while
  // that write is in flight toggles the box back off.
  const confirmCheckbox = modal.getByRole('checkbox', { name: /ik heb de herstelcode opgeslagen/i });
  await confirmCheckbox.check();
  await expect(confirmCheckbox).toBeChecked({ timeout: 2000 });

  // Click "Kopieer naar klembord" for coverage; it only ever ticks the box.
  const copyBtn = modal.getByRole('button', { name: /kopieer naar klembord/i });
  await copyBtn.click();
  await expect(confirmCheckbox).toBeChecked();

  // Intercept the download triggered by "Download bestand".
  const downloadPromise = page.waitForEvent('download');
  const downloadBtn = modal.getByRole('button', { name: /download bestand/i });
  await downloadBtn.click();
  const download = await downloadPromise;

  // Save to temp file and parse.
  const tmpFile = path.join(os.tmpdir(), `waggle-e2e-enc-${process.pid}.json`);
  try {
    await download.saveAs(tmpFile);
    const raw = await fs.readFile(tmpFile, 'utf-8');
    const bundle = JSON.parse(raw) as Record<string, unknown>;

    // Assert encrypted bundle shape.
    expect(bundle.encrypted).toBe(true);
    expect(bundle.cipher).toBe('aes-256-gcm');
    expect(typeof bundle.nonce).toBe('string');
    expect((bundle.nonce as string).length).toBeGreaterThan(0);
    expect(typeof bundle.ciphertext).toBe('string');
    expect((bundle.ciphertext as string).length).toBeGreaterThan(0);
    expect(bundle.format_version).toBe(1);
  } finally {
    await fs.unlink(tmpFile).catch(() => undefined);
  }
});
