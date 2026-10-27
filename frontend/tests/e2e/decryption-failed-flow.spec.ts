/**
 * Test 4: Wrong recovery key -> decryption-failed error on the recovery-key
 * field itself, with focus returned to the #import-recovery-key input.
 *
 * We construct an encrypted bundle in TypeScript using Node.js built-in crypto
 * (AES-256-GCM, matching what the backend crypto_bundle.py produces), then
 * supply a deliberately wrong recovery key in the wizard.
 */
import { createCipheriv, randomBytes } from 'crypto';
import { expect, test } from './fixtures/stack';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { login } from './fixtures/login';

/**
 * Build a minimal encrypted bundle using Node.js crypto (AES-256-GCM),
 * compatible with the backend's crypto_bundle.py format.
 *
 * Returns the file path and the real recovery key (which we intentionally
 * do NOT use in the test so decryption fails).
 */
async function buildEncryptedBundle(
  filePath: string,
): Promise<{ filePath: string; realKey: string }> {
  const plain = JSON.stringify({
    format_version: 1,
    exported_at: '2024-01-01T00:00:00Z',
    encrypted: false,
    data: {
      cards: [],
      settings: {
        sync_interval_seconds: 300,
        theme: 'system',
        open_links_in_desktop_app: false,
      },
      outgoing_posts: [],
    },
  });

  // Generate a 32-byte key and 12-byte nonce (mirrors crypto_bundle.py).
  const keyBytes = randomBytes(32);
  const nonce = randomBytes(12);

  const cipher = createCipheriv('aes-256-gcm', keyBytes, nonce);
  const plainBuf = Buffer.from(plain, 'utf-8');
  const ct = Buffer.concat([cipher.update(plainBuf), cipher.final()]);
  const tag = cipher.getAuthTag(); // 16 bytes

  // ciphertext = ct + tag, base64url-encoded (matching Python urlsafe_b64encode).
  const ciphertextB64 = Buffer.concat([ct, tag]).toString('base64url');
  const nonceB64 = nonce.toString('base64url');
  const realKey = keyBytes.toString('base64url');

  const bundle = {
    format_version: 1,
    encrypted: true,
    cipher: 'aes-256-gcm',
    nonce: nonceB64,
    ciphertext: ciphertextB64,
  };

  await fs.writeFile(filePath, JSON.stringify(bundle));
  return { filePath, realKey };
}

test('wrong recovery key shows a field error and focuses the key field', async ({
  page,
}) => {
  const tmpFile = path.join(os.tmpdir(), `waggle-e2e-enc2-${process.pid}.json`);

  try {
    await buildEncryptedBundle(tmpFile);

    await login(page);
    await page.goto('/instellingen');
    await page.getByRole('heading', { name: 'Mijn data' }).scrollIntoViewIfNeeded();

    // Upload the encrypted bundle; the recovery-key field should appear.
    const fileInput = page.getByLabel('Exportbestand', { exact: true });
    await fileInput.setInputFiles(tmpFile);

    // Resolves to the native <input> inside nldd-password-field's shadow root -
    // nldd-form-field keeps the consumer-set input-id and forwards it there.
    const recoveryKeyInput = page.locator('#import-recovery-key');
    await expect(recoveryKeyInput).toBeVisible({ timeout: 5_000 });

    // Type a wrong 44-char URL-safe base64 key (valid format but wrong bits).
    const wrongKey = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';
    await recoveryKeyInput.fill(wrongKey);

    // Click "Volgende" to trigger the dry-run import (which decrypts).
    await page.getByRole('button', { name: /start import/i }).first().click();

    // The error lands on the field itself, not in the panel-wide banner. The
    // error text is display:none until nldd-form-field marks it invalid.
    const fieldError = page.locator('#import-recovery-key-error');
    await expect(fieldError).toBeVisible({ timeout: 10_000 });
    await expect(fieldError).toContainText(/herstelcode/i);

    // Focus must return to the recovery-key input.
    await expect(recoveryKeyInput).toBeFocused({ timeout: 2_000 });
  } finally {
    await fs.unlink(tmpFile).catch(() => undefined);
  }
});
