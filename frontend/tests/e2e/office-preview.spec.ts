import type { APIRequestContext, Page, Route } from '@playwright/test';

import { stubCardContent } from './fixtures/cardContent';
import { login } from './fixtures/login';
import { expect, test } from './fixtures/stack';

// The cap the modal mirrors (officePreview.ts): 20 MiB.
const OVER_THE_CAP = 20 * 1024 * 1024 + 1;
const IPHONE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';

const TINY_PDF = Buffer.from(
  '%PDF-1.4\n' +
    '1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n' +
    '2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n' +
    '3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\n' +
    'trailer<</Root 1 0 R/Size 4>>\n%%EOF\n',
);

const SOURCE_ID = 'post-office-preview';
const ATTACHMENTS = [
  { id: 'doc-1', name: 'notulen.docx', mime_type: 'application/octet-stream', kind: 'other' },
  { id: 'xls-1', name: 'begroting.xlsx', mime_type: 'application/octet-stream', kind: 'other' },
  { id: 'big-1', name: 'groot.docx', mime_type: 'application/octet-stream', kind: 'other', size: OVER_THE_CAP },
];

function problem(code: string, status: number, detail: string) {
  return {
    status,
    contentType: 'application/problem+json',
    body: JSON.stringify({ type: `/problems/document-preview/${code}`, title: 'Geen voorbeeld', status, detail }),
  };
}

const BUSY = 'Er wordt nu een ander voorbeeld gemaakt. Probeer het zo opnieuw.';

async function seedCard(request: APIRequestContext): Promise<void> {
  const loginResp = await request.post('/api/auth/login', {
    headers: { 'Content-Type': 'application/json' },
  });
  if (!loginResp.ok()) throw new Error(`Login failed: ${loginResp.status()}`);
  const cookie = (loginResp.headers()['set-cookie'] ?? '').split(';')[0];
  const now = new Date().toISOString();
  const imported = await request.post('/api/me/import', {
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    data: {
      mode: 'merge',
      apply_settings: [],
      bundle: {
        format_version: 1,
        exported_at: now,
        encrypted: false,
        data: {
          cards: [
            {
              id: crypto.randomUUID(),
              source: 'mattermost',
              source_id: SOURCE_ID,
              track: 'todo',
              position: 100,
              started_at: new Date(Date.now() - 60_000).toISOString(),
              created_at: now,
              updated_at: now,
              source_data: {
                post_id: SOURCE_ID,
                channel_id: 'chan-1',
                channel_name: 'general',
                permalink: `https://mm.example/team1/pl/${SOURCE_ID}`,
                thread_root_id: null,
              },
            },
          ],
          settings: { sync_interval_seconds: 600, theme: 'system', open_links_in_desktop_app: false },
        },
      },
    },
  });
  if (!imported.ok()) throw new Error(`Import failed: ${imported.status()} ${await imported.text()}`);
}

async function wipeCards(request: APIRequestContext): Promise<void> {
  const loginResp = await request.post('/api/auth/login', {
    headers: { 'Content-Type': 'application/json' },
  });
  if (!loginResp.ok()) return;
  const cookie = (loginResp.headers()['set-cookie'] ?? '').split(';')[0];
  await request.post('/api/me/import', {
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    data: {
      mode: 'replace',
      apply_settings: [],
      bundle: {
        format_version: 1,
        exported_at: new Date().toISOString(),
        encrypted: false,
        data: {
          cards: [],
          settings: { sync_interval_seconds: 600, theme: 'system', open_links_in_desktop_app: false },
        },
      },
    },
  });
}

type Fulfillment = Parameters<Route['fulfill']>[0];

/** Records every request to the converted-PDF endpoint, and answers it with `answer`. */
async function stubPdfEndpoint(
  page: Page,
  answer: (n: number) => Fulfillment | Promise<Fulfillment>,
): Promise<string[]> {
  const urls: string[] = [];
  await page.route('**/api/mm/file/*/pdf/**', async (route) => {
    urls.push(route.request().url());
    await route.fulfill(await answer(urls.length));
  });
  return urls;
}

// Focus is in the dialog when the active element sits under the named window
// (the frame's own focus, inside the iframe, counts through its element).
async function focusIsInDialog(page: Page, filename: string): Promise<boolean> {
  return page.evaluate(
    (label) => !!document.activeElement?.closest(`nldd-window[accessible-label="Voorvertoning ${label}"]`),
    filename,
  );
}

const PDF_OK = { status: 200, contentType: 'application/pdf', body: TINY_PDF };

// Scoped to the preview dialog: the page behind it is inert and is scanned by
// accessibility.spec.ts.
async function axeViolations(page: Page): Promise<string[]> {
  return page.evaluate(async () => {
    const runner = (window as unknown as {
      axe: {
        run: (ctx: object, opts: object) => Promise<{ violations: { id: string; nodes: unknown[] }[] }>;
      };
    }).axe;
    const result = await runner.run(
      { include: ['nldd-window[accessible-label^="Voorvertoning"]'], exclude: ['[id^="nldd-tooltip-"]'] },
      { resultTypes: ['violations'], rules: { 'label-content-name-mismatch': { enabled: true } } },
    );
    return result.violations.map((v) => `${v.id} x${v.nodes.length}`);
  });
}

test.describe('office document preview', () => {
  test.beforeAll(async ({ request }) => {
    await seedCard(request);
  });

  test.afterAll(async ({ request }) => {
    await wipeCards(request);
  });

  test.beforeEach(async ({ page }) => {
    await stubCardContent(page, { [SOURCE_ID]: { message: 'Documenten', team_name: 'team1', attachments: ATTACHMENTS } });
    await page.route('**/api/mm/file/**', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/octet-stream',
        headers: { 'content-disposition': 'attachment; filename="download.bin"' },
        body: 'bytes',
      }),
    );
    await page.route('**/api/accounts', (route) =>
      route.fulfill({
        json: {
          accounts: [
            {
              id: 'a1',
              provider: 'mattermost',
              label: 'Rijksoverheid',
              base_url: 'https://mm.example.com',
              connected: true,
              status: 'ok',
              status_detail: null,
              username: 'sam',
              last_verified_at: new Date().toISOString(),
            },
          ],
        },
      }),
    );
    await page.route('**/api/auth/me', async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, json: { ...(await response.json()), document_preview: true } });
    });
    await page.addInitScript({ path: 'node_modules/axe-core/axe.min.js' });
    // A frame needs a PDF viewer, which headless Chromium may lack; the phone
    // tests below do not depend on this.
    await page.addInitScript(() => {
      Object.defineProperty(Navigator.prototype, 'pdfViewerEnabled', { get: () => true });
    });
  });

  // The axe scans open the preview from the card's own modal: opened from the
  // list, Modal.vue's <header> becomes a second banner landmark next to the
  // page's (landmark-no-duplicate-banner), for every preview, not this one.
  async function openFromCardModal(page: Page, filename: string): Promise<void> {
    // Not the first card: the worker's database keeps cards an earlier spec left.
    await page
      .getByRole('article')
      .filter({ has: page.getByRole('button', { name: `${filename} previewen` }) })
      .focus();
    await page.keyboard.press('Enter');
    await page
      .locator('nldd-window[accessible-label^="Kaartdetails"]')
      .getByRole('button', { name: `${filename} previewen` })
      .click();
  }

  const dialogOf = (page: Page, filename: string) =>
    page.locator(`nldd-window[accessible-label="Voorvertoning ${filename}"]`);

  test('opens from the keyboard, frames the PDF, and gives focus back on Escape', async ({ page }) => {
    const urls = await stubPdfEndpoint(page, () => PDF_OK);
    await login(page);

    const cardButton = page.getByRole('button', { name: 'notulen.docx previewen' });
    await cardButton.focus();
    await page.keyboard.press('Enter');

    const dialog = dialogOf(page, 'notulen.docx');
    await expect(dialog.locator('iframe')).toHaveAttribute('src', /^blob:/);
    expect(urls).toHaveLength(1);
    expect(urls[0]).toContain('/pdf/voorbeeld.pdf?account_id=');
    expect(urls[0]).not.toContain('notulen');

    // Escape from one of the dialog's own controls, not only from the frame.
    await dialog.getByRole('button', { name: 'Nieuw tabblad' }).focus();
    await page.keyboard.press('Escape');

    await expect(dialog).toHaveCount(0);
    await expect(cardButton).toBeFocused();
  });

  test('opening the same attachment again converts nothing a second time', async ({ page }) => {
    const urls = await stubPdfEndpoint(page, () => PDF_OK);
    await login(page);

    const cardButton = page.getByRole('button', { name: 'notulen.docx previewen' });
    await cardButton.click();
    await expect(dialogOf(page, 'notulen.docx').locator('iframe')).toHaveAttribute('src', /^blob:/);
    await page.keyboard.press('Escape');
    await expect(dialogOf(page, 'notulen.docx')).toHaveCount(0);
    await cardButton.click();
    await expect(dialogOf(page, 'notulen.docx').locator('iframe')).toHaveAttribute('src', /^blob:/);

    expect(urls).toHaveLength(1);
  });

  test('a busy converter says so, and "Opnieuw proberen" asks again', async ({ page }) => {
    const urls = await stubPdfEndpoint(page, (n) => (n === 1 ? problem('busy', 503, BUSY) : PDF_OK));
    await login(page);

    await page.getByRole('button', { name: 'notulen.docx previewen' }).click();
    const dialog = dialogOf(page, 'notulen.docx');
    await expect(dialog.getByRole('alert')).toContainText(BUSY);
    await expect(dialog.getByRole('link', { name: 'Download' })).toBeVisible();

    await dialog.getByRole('button', { name: 'Opnieuw proberen' }).click();

    await expect(dialog.locator('iframe')).toHaveAttribute('src', /^blob:/);
    await expect(dialog.getByRole('alert')).toHaveCount(0);
    expect(urls).toHaveLength(2);
    expect(await focusIsInDialog(page, 'notulen.docx')).toBe(true);
    await expect(dialog.getByRole('status')).toHaveText('Voorbeeld geladen.');
  });

  test('a retry that fails again puts focus on the new "Opnieuw proberen"', async ({ page }) => {
    const urls = await stubPdfEndpoint(page, () => problem('busy', 503, BUSY));
    await login(page);

    await page.getByRole('button', { name: 'notulen.docx previewen' }).click();
    const dialog = dialogOf(page, 'notulen.docx');
    const retry = dialog.getByRole('button', { name: 'Opnieuw proberen' });
    await retry.click();

    await expect.poll(() => urls.length).toBe(2);
    await expect(retry).toBeFocused();
  });

  test('a dead Mattermost token says so and does not leave for the login page', async ({ page }) => {
    await stubPdfEndpoint(page, () => ({
      status: 401,
      contentType: 'application/json',
      body: JSON.stringify({ detail: 'token invalid' }),
    }));
    await login(page);
    const before = new URL(page.url()).pathname;

    await page.getByRole('button', { name: 'notulen.docx previewen' }).click();
    const dialog = dialogOf(page, 'notulen.docx');
    await expect(dialog.getByRole('alert')).toContainText(
      'Je Mattermost-token is niet meer geldig. Koppel de server opnieuw in Instellingen.',
    );
    await expect(dialog.getByRole('button', { name: 'Opnieuw proberen' })).toHaveCount(0);
    await expect(dialog).toHaveCount(1);
    expect(new URL(page.url()).pathname).toBe(before);
  });

  test('on a narrow screen "Meer" still offers Download and Nieuw tabblad', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await stubPdfEndpoint(page, () => PDF_OK);
    await login(page);

    await page.getByRole('button', { name: 'notulen.docx previewen' }).click();
    const dialog = dialogOf(page, 'notulen.docx');
    await expect(dialog.locator('iframe')).toHaveAttribute('src', /^blob:/);
    await expect(dialog.getByRole('button', { name: 'Nieuw tabblad' })).toBeHidden();

    await dialog.getByRole('button', { name: 'Meer' }).click();
    const download = page.getByRole('menuitem', { name: 'Download' });
    await expect(download).toBeVisible();
    await expect(download).toHaveAttribute('href', /\/api\/mm\/file\/doc-1\?account_id=.*&disposition=attachment/);
    await expect(page.getByRole('menuitem', { name: 'Nieuw tabblad' })).toBeVisible();
  });

  test('a password-protected file gets its own message and no retry', async ({ page }) => {
    await stubPdfEndpoint(page, () => problem('password-protected', 422, 'Dit bestand is met een wachtwoord beveiligd.'));
    await login(page);

    await page.getByRole('button', { name: 'notulen.docx previewen' }).click();
    const dialog = dialogOf(page, 'notulen.docx');
    await expect(dialog.getByRole('alert')).toContainText('Dit bestand is met een wachtwoord beveiligd.');
    await expect(dialog.getByRole('button', { name: 'Opnieuw proberen' })).toHaveCount(0);
  });

  test('a file above the cap says so without asking the server', async ({ page }) => {
    const urls = await stubPdfEndpoint(page, () => PDF_OK);
    await login(page);

    await page.getByRole('button', { name: 'groot.docx previewen' }).click();

    await expect(dialogOf(page, 'groot.docx').getByRole('alert')).toContainText(
      'Dit bestand is te groot voor een voorbeeld.',
    );
    expect(urls).toHaveLength(0);
  });

  test('a spreadsheet downloads instead of opening a preview', async ({ page }) => {
    const urls = await stubPdfEndpoint(page, () => PDF_OK);
    await login(page);

    const cardButton = page.getByRole('button', { name: 'begroting.xlsx downloaden' });
    await expect(cardButton).toContainText('Rekenblad');
    const download = page.waitForEvent('download');
    await cardButton.click();
    expect((await download).url()).toContain('/api/mm/file/xls-1');

    await expect(page.locator('nldd-window')).toHaveCount(0);
    expect(urls).toHaveLength(0);
  });

  test.describe('on an iPhone', () => {
    test.use({ userAgent: IPHONE_UA, viewport: { width: 390, height: 844 } });

    test('a tap opens the endpoint in a tab of its own, as a PDF does', async ({ page }) => {
      const urls = await stubPdfEndpoint(page, () => PDF_OK);
      await page.addInitScript(() => {
        const opened: string[] = [];
        (window as unknown as { __opened: string[] }).__opened = opened;
        window.open = (url) => {
          opened.push(String(url));
          return null;
        };
      });
      await login(page);

      await page.getByRole('button', { name: 'notulen.docx previewen' }).click();

      await expect
        .poll(() => page.evaluate(() => (window as unknown as { __opened: string[] }).__opened))
        .toEqual([expect.stringMatching(/\/api\/mm\/file\/doc-1\/pdf\/notulen\.pdf\?account_id=/)]);
      await expect(page.locator('nldd-window')).toHaveCount(0);
      expect(urls).toHaveLength(0);
    });
  });

  test('the loading state is a polite status and has no axe violations', async ({ page }) => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    await stubPdfEndpoint(page, async () => {
      await gate;
      return PDF_OK;
    });
    await login(page);

    await openFromCardModal(page, 'notulen.docx');
    const dialog = dialogOf(page, 'notulen.docx');
    await expect(dialog.getByRole('status').filter({ hasText: 'Voorbeeld maken...' })).toBeVisible();

    expect(await axeViolations(page)).toEqual([]);
    release();
    await expect(dialog.locator('iframe')).toHaveAttribute('src', /^blob:/);
  });

  test('the error state has no axe violations', async ({ page }) => {
    await stubPdfEndpoint(page, () =>
      problem(
        'timeout',
        504,
        'Het voorbeeld maken duurde te lang. Dit bestand is te groot of te ingewikkeld voor een voorbeeld.',
      ),
    );
    await login(page);

    await openFromCardModal(page, 'notulen.docx');
    await expect(dialogOf(page, 'notulen.docx').getByRole('alert')).toContainText(
      'Het voorbeeld maken duurde te lang.',
    );

    expect(await axeViolations(page)).toEqual([]);
  });
});
