import { expect, test } from './fixtures/stack';

import { MAX_VISIBLE_ATTACHMENTS } from '../../src/components/attachments/attachmentLimits';
import { stubCardContent, type CardContentOverrides } from './fixtures/cardContent';
import { login } from './fixtures/login';
// Mirror the env var that playwright.config.ts uses; defaults to the same 18190.

// 1x1 transparent PNG (smallest valid PNG).
const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
const PNG_BUFFER = Buffer.from(PNG_BASE64, 'base64');

// Fake connected-account response so NogTeDoen.vue renders cards instead of EmptyState.
const FAKE_ACCOUNTS = JSON.stringify({
  accounts: [
    {
      provider: 'mattermost',
      connected: true,
      status: 'ok',
      status_detail: null,
      username: 'tester',
      last_verified_at: new Date().toISOString(),
    },
  ],
});

interface AttachmentSeed {
  id: string;
  name: string;
  mime_type: string;
  kind?: 'image' | 'pdf' | 'other';
  size?: number;
}

const MEDIA_ATTACHMENTS: AttachmentSeed[] = [
  { id: 'media-vid', name: 'clip.mp4', mime_type: 'video/mp4' },
  { id: 'media-html', name: 'report.html', mime_type: 'text/html' },
  { id: 'media-pdf', name: 'notulen.pdf', mime_type: 'application/pdf', kind: 'pdf' },
];

// The file on the card a queued reply answers: QueuedRow on /uitgaande-post shows it.
const QUEUED_FILE: AttachmentSeed = {
  id: 'devpdfkaart02',
  name: 'notulen.pdf',
  mime_type: 'application/pdf',
  kind: 'pdf',
  size: 4096,
};
const QUEUED_REPLY = 'Wachtend antwoord op een bericht met een bijlage';

function makeImageAttachments(n: number, prefix: string): AttachmentSeed[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `${prefix}-img-${i}`,
    name: `image-${i}.png`,
    mime_type: 'image/png',
    kind: 'image' as const,
  }));
}

function makePdfAttachments(n: number, prefix: string): AttachmentSeed[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `${prefix}-pdf-${i}`,
    name: `doc-${i}.pdf`,
    mime_type: 'application/pdf',
    kind: 'pdf' as const,
  }));
}

// Message and attachments are served by the content endpoint now, so the seed
// records them here and the route stub in beforeEach replays them per card.
const CARD_CONTENT: Record<string, CardContentOverrides> = {};

// opts.id is a human-readable label used to build source_id, not the bundle's
// card id: CardRecord.id is a real uuid.UUID, so it is minted fresh here.
function makeCard(opts: { id: string; attachments: AttachmentSeed[]; message: string }) {
  const now = new Date().toISOString();
  CARD_CONTENT[`post-${opts.id}`] = {
    message: opts.message,
    author_display_name: 'Tester',
    author_username: 'tester',
    channel_display_name: 'General',
    team_name: 'team1',
    attachments: opts.attachments.map((a) => ({ ...a, kind: a.kind ?? 'other' })),
  };
  return {
    id: crypto.randomUUID(),
    source: 'mattermost',
    source_id: `post-${opts.id}`,
    track: 'todo',
    position: 100,
    created_at: now,
    updated_at: now,
    source_data: {
      post_id: `post-${opts.id}`,
      channel_id: 'chan-1',
      channel_name: 'general',
      permalink: `https://mm.example/team1/pl/post-${opts.id}`,
      thread_root_id: null,
    },
  };
}

// IDs that the bundle uses internally; the import-service stores cards with
// fresh UUIDs (so cross-user imports cannot collide on global UNIQUE id),
// so callers must translate via the cardIdMap below before driving the DOM.
const BUNDLE_CARD_IDS = ['c4', 'c12', 'p6', 'p9', 'narrow', 'media', 'queued'] as const;
const cardIdMap = new Map<string, string>();

// Seed all test cards via the REST API (no import wizard UI, no bcrypt overhead per test).
async function seedAllCards(request: import('@playwright/test').APIRequestContext): Promise<void> {
  // Login via API - no CSRF needed (origin header is absent from node requests).
  const loginResp = await request.post(`/api/auth/login`, {
    headers: { 'Content-Type': 'application/json' },
  });
  if (!loginResp.ok()) {
    throw new Error(`Login failed: ${loginResp.status()} ${await loginResp.text()}`);
  }

  // Extract the session cookie from the Set-Cookie header.
  const setCookie = loginResp.headers()['set-cookie'] ?? '';
  const sessionCookie = setCookie.split(';')[0]; // "waggle_session=<value>"

  const bundle = {
    format_version: 1,
    exported_at: new Date().toISOString(),
    encrypted: false,
    data: {
      cards: [
        // Counts scale with the cap so the overflow cards always overflow by a
        // fixed amount: MAX+3 images hides 4 (a "+4" chip), MAX+2 pdfs hides 3.
        makeCard({ id: 'c4',     attachments: makeImageAttachments(4,  'c4'),     message: '4 images' }),
        makeCard({ id: 'c12',    attachments: makeImageAttachments(MAX_VISIBLE_ATTACHMENTS + 3, 'c12'), message: 'images past the cap' }),
        makeCard({ id: 'p6',     attachments: makePdfAttachments(6,   'p6'),     message: '6 pdfs' }),
        makeCard({ id: 'p9',     attachments: makePdfAttachments(MAX_VISIBLE_ATTACHMENTS + 2, 'p9'), message: 'pdfs past the cap' }),
        makeCard({ id: 'narrow', attachments: makeImageAttachments(8,  'narrow'), message: 'narrow' }),
        makeCard({ id: 'media',  attachments: MEDIA_ATTACHMENTS,                  message: 'video + html' }),
        makeCard({ id: 'queued', attachments: [QUEUED_FILE],                      message: 'queued reply' }),
      ],
      settings: {
        sync_interval_seconds: 600,
        theme: 'dark',
        open_links_in_desktop_app: false,
      },
    },
  };

  const importResp = await request.post(`/api/me/import`, {
    data: { mode: 'merge', bundle, apply_settings: [] },
    headers: {
      'Content-Type': 'application/json',
      Cookie: sessionCookie,
    },
  });
  if (!importResp.ok()) {
    throw new Error(`Import failed: ${importResp.status()} ${await importResp.text()}`);
  }

  // Resolve bundle-id -> DB id via /api/cards (filters by source_id).
  const listResp = await request.get(`/api/cards?limit=200`, {
    headers: { Cookie: sessionCookie },
  });
  if (!listResp.ok()) {
    throw new Error(`/api/cards lookup failed: ${listResp.status()}`);
  }
  const list = (await listResp.json()) as { items: Array<{ id: string; source_id: string }> };
  cardIdMap.clear();
  for (const bundleId of BUNDLE_CARD_IDS) {
    const card = list.items.find((c) => c.source_id === `post-${bundleId}`);
    if (!card) {
      throw new Error(`seeded card not found: bundleId=${bundleId}`);
    }
    cardIdMap.set(bundleId, card.id);
  }

  const queued = await request.post(`/api/cards/${cardIdMap.get('queued')}/scheduled-posts`, {
    data: {
      content: QUEUED_REPLY,
      scheduled_at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
      abort_on_thread_change: false,
      mark_card_done_on_send: false,
      file_refs: [],
      sequence: 0,
    },
    headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
  });
  if (!queued.ok()) {
    throw new Error(`Scheduling the queued reply failed: ${queued.status()} ${await queued.text()}`);
  }
}

function dbId(bundleId: string): string {
  const id = cardIdMap.get(bundleId);
  if (!id) {
    throw new Error(`cardIdMap not yet populated for ${bundleId} - call seedAllCards first`);
  }
  return id;
}

// Wipes seeded cards so this spec doesn't pollute the shared test DB
// for sibling specs that run after it.
async function wipeAllCards(request: import('@playwright/test').APIRequestContext): Promise<void> {
  const loginResp = await request.post(`/api/auth/login`, {
    headers: { 'Content-Type': 'application/json' },
  });
  if (!loginResp.ok()) return;
  const sessionCookie = (loginResp.headers()['set-cookie'] ?? '').split(';')[0];
  await request.post(`/api/me/import`, {
    data: {
      mode: 'replace',
      bundle: {
        format_version: 1,
        exported_at: new Date().toISOString(),
        encrypted: false,
        data: {
          cards: [],
          settings: { sync_interval_seconds: 600, theme: 'system', open_links_in_desktop_app: false },
        },
      },
      apply_settings: [],
    },
    headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
  });
}

// All cards are seeded once in beforeAll, then each test just navigates to / and asserts.
test.describe('AttachmentPreview multi-attachment rendering', () => {
  // Seeded once for the whole suite; subsequent beforeEach uses a login.
  test.beforeAll(async ({ request }) => {
    await seedAllCards(request);
  });

  test.afterAll(async ({ request }) => {
    await wipeAllCards(request);
  });

  test.beforeEach(async ({ page }) => {
    // The messages and their attachments: no Mattermost server to fetch from.
    await stubCardContent(page, CARD_CONTENT);
    // Mock file proxy so <img> elements resolve without a real MM server.
    await page.route('**/api/mm/file/**', (route) =>
      route.fulfill({ contentType: 'image/png', body: PNG_BUFFER }),
    );
    // Mock accounts so Nog te doen renders cards instead of the EmptyState welcome screen.
    await page.route('**/api/accounts', (route) =>
      route.fulfill({ contentType: 'application/json', body: FAKE_ACCOUNTS }),
    );
    // Pre-answer /api/settings so TanStack Query doesn't retry 401s during the
    // login→navigate transition (those retries would fire notifyAuthExpired and
    // cancel the in-flight navigation, causing a race condition back to /inloggen).
    await page.route('**/api/settings', (route) =>
      route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({ sync_interval_seconds: 600, theme: 'dark', open_links_in_desktop_app: false, shortcuts_enabled: true }),
      }),
    );
    // Mint a dev-session cookie via the API helper; Phase 3 removed the
    // password form from Login.vue so we cannot fill it from the page anymore.
    await login(page);
  });

  test('4 images: alle thumbs zichtbaar, geen +N-chip', async ({ page }) => {
    // Target nldd-card specifically to avoid strict-mode conflict with the <li> sortable wrapper.
    const card = page.locator(`nldd-card[data-card-id="${dbId('c4')}"]`);
    await expect(card).toBeVisible();
    await expect(card.locator('img[src*="/api/mm/file/"]')).toHaveCount(4);
    await expect(card.getByText(/^\+\d+$/)).toHaveCount(0);
  });

  test('images past the cap: (MAX-1) thumbs + a +4 chip', async ({ page }) => {
    const card = page.locator(`nldd-card[data-card-id="${dbId('c12')}"]`);
    await expect(card).toBeVisible();
    await expect(card.locator('img[src*="/api/mm/file/"]')).toHaveCount(MAX_VISIBLE_ATTACHMENTS - 1);
    await expect(card.getByRole('button', { name: /verborgen afbeeldingen/i })).toContainText('+4');
  });

  test('6 PDFs: alle file-chips zichtbaar, geen +N', async ({ page }) => {
    const card = page.locator(`nldd-card[data-card-id="${dbId('p6')}"]`);
    await expect(card).toBeVisible();
    await expect(card.locator('a[href*="/api/mm/file/"]')).toHaveCount(6);
    await expect(card.getByText(/^\+\d+$/)).toHaveCount(0);
  });

  test('pdfs past the cap: (MAX-1) chips + a +3 chip', async ({ page }) => {
    const card = page.locator(`nldd-card[data-card-id="${dbId('p9')}"]`);
    await expect(card).toBeVisible();
    await expect(card.locator('a[href*="/api/mm/file/"]')).toHaveCount(MAX_VISIBLE_ATTACHMENTS - 1);
    await expect(card.getByText('+3', { exact: true })).toBeVisible();
  });

  test('video-kaart: klik opent een in-page <video>-speler', async ({ page }) => {
    const card = page.locator(`nldd-card[data-card-id="${dbId('media')}"]`);
    await expect(card).toBeVisible();
    await card.getByRole('button', { name: /clip\.mp4 afspelen/i }).click();
    // Media lightbox is teleported to <body>, so query the page, not the card.
    const video = page.locator('video[src*="/api/mm/file/media-vid"]');
    await expect(video).toBeVisible();
    // Closing restores the list.
    await page.getByRole('button', { name: 'Sluiten' }).click();
    await expect(video).toHaveCount(0);
  });

  test('html-kaart: klik opent direct sandboxed preview; nieuw tabblad opent de preview-URL', async ({
    page,
    context,
  }) => {
    const card = page.locator(`nldd-card[data-card-id="${dbId('media')}"]`);
    await expect(card).toBeVisible();
    await card.getByRole('button', { name: /report\.html previewen/i }).click();
    // Default is the safe preview: sandboxed iframe (allow-scripts, NO allow-same-origin).
    const frame = page.locator('iframe[sandbox="allow-scripts"]');
    await expect(frame).toBeVisible();
    await expect(frame).toHaveAttribute('src', /preview=html/);
    // "Nieuw tabblad" opens the same sandboxed ?preview=html endpoint - no warning.
    const popupPromise = context.waitForEvent('page');
    await page.getByRole('button', { name: /Nieuw tabblad/i }).click();
    const popup = await popupPromise;
    expect(popup.url()).toMatch(/preview=html/);
    await popup.close();
  });

  test('pdf-kaart: klik opent een in-page pdf-preview (geen sandbox)', async ({ page }) => {
    // Headless Chromium may have no PDF viewer, which makes canEmbedPdf() false.
    await page.addInitScript(() => {
      Object.defineProperty(Object.getPrototypeOf(navigator), 'pdfViewerEnabled', { get: () => true });
    });
    await page.goto('/nog-te-doen');
    const card = page.locator(`nldd-card[data-card-id="${dbId('media')}"]`);
    await expect(card).toBeVisible();
    await card.getByRole('button', { name: /notulen\.pdf openen/i }).click();
    // Scope on the nldd-window host: its <dialog> is in the shadow root, and
    // the slotted content is not a DOM descendant of that dialog.
    // The accessible name carries the filename, so match on the prefix.
    const dialog = page.locator('nldd-window[accessible-label^="PDF-voorvertoning"]');
    await expect(dialog).toBeAttached();
    const frame = dialog.locator('iframe');
    // Loaded via the named URL so the browser viewer shows the real filename.
    await expect(frame).toHaveAttribute('src', /\/api\/mm\/file\/media-pdf\/notulen\.pdf/);
    // The header shows the name through nldd-toolbar-title's `text` attribute,
    // which renders inside its shadow root - so assert the attribute.
    await expect(dialog.locator('nldd-toolbar-title')).toHaveAttribute('text', 'notulen.pdf');
    // PDF is inline-safe; it is NOT routed through the sandboxed html preview.
    await expect(frame).not.toHaveAttribute('src', /preview=html/);
  });

  test('a file card keeps its name clear of the download button', async ({ page }) => {
    const card = page.locator(`nldd-card[data-card-id="${dbId('media')}"]`);
    await expect(card).toBeVisible();
    const main = card.getByRole('button', { name: /notulen\.pdf openen/i });
    const download = card.getByRole('link', { name: /notulen\.pdf downloaden/i });
    // The name is cut off at the main button's content box, so that box has to
    // end before the download button starts.
    const textEnd = await main.evaluate(
      (el) => el.getBoundingClientRect().right - parseFloat(getComputedStyle(el).paddingRight),
    );
    const box = await download.boundingBox();
    expect(box).not.toBeNull();
    expect(textEnd).toBeLessThanOrEqual(box!.x + 0.5);
  });

  // QueuedRow is one clickable nldd-card, with the file block lifted above its
  // overlay: every control has to do its own thing, and the rest is the row's.
  test('a file in a queued post: download, preview and the row each do their own thing', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      Object.defineProperty(Object.getPrototypeOf(navigator), 'pdfViewerEnabled', { get: () => true });
    });
    await page.goto('/uitgaande-post');
    const row = page.locator('nldd-card', { hasText: QUEUED_REPLY });
    await expect(row).toBeVisible();
    const windows = page.locator('nldd-window');

    // A download request bypasses page.route, so the stack answers it (there is
    // no Mattermost behind it): the URL is what shows the link was followed.
    const downloading = page.waitForEvent('download');
    await row.getByRole('link', { name: /notulen\.pdf downloaden/i }).click();
    const download = await downloading;
    expect(download.url()).toMatch(/\/api\/mm\/file\/devpdfkaart02\?.*disposition=attachment/);
    await expect(windows).toHaveCount(0);

    await row.getByRole('button', { name: /notulen\.pdf openen/i }).click();
    await expect(page.locator('nldd-window[accessible-label^="PDF-voorvertoning"]')).toBeAttached();
    await expect(windows).toHaveCount(1);
    await page.keyboard.press('Escape');
    await expect(windows).toHaveCount(0);

    // The time column holds nothing that is lifted, so a click there is the row's.
    await row.click({ position: { x: 12, y: 12 } });
    await expect(page.locator('nldd-window[accessible-label^="Kaartdetails"]')).toBeVisible();
    await expect(page.locator('nldd-window[accessible-label^="PDF-voorvertoning"]')).toHaveCount(0);
  });

  // A clickable nldd-card reacts to the focus of any card overlay inside it, so
  // a file drawn as one would light up the row's focus ring as well.
  // data-action-focused is the attribute NLDD's card draws that ring from.
  test('a file in a queued post takes keyboard focus without the row', async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(Object.getPrototypeOf(navigator), 'pdfViewerEnabled', { get: () => true });
    });
    await page.goto('/uitgaande-post');
    const row = page.locator('nldd-card', { hasText: QUEUED_REPLY });
    await expect(row).toBeVisible();
    const main = row.getByRole('button', { name: /notulen\.pdf openen/i });

    await main.focus();
    await page.keyboard.press('Shift+Tab');
    await expect(row.getByRole('button', { name: /^Open kaart/ })).toBeFocused();
    await expect(row).toHaveAttribute('data-action-focused', '');

    await page.keyboard.press('Tab');
    await expect(main).toBeFocused();
    await expect(row).not.toHaveAttribute('data-action-focused');
    await page.keyboard.press('Enter');
    await expect(page.locator('nldd-window[accessible-label^="PDF-voorvertoning"]')).toBeAttached();
    await page.keyboard.press('Escape');

    await main.focus();
    await page.keyboard.press('Tab');
    await expect(row.getByRole('link', { name: /notulen\.pdf downloaden/i })).toBeFocused();
    await expect(row).not.toHaveAttribute('data-action-focused');
  });

  // iOS shows only the first page of a PDF in an iframe, so there the tap skips
  // the preview and hands the file to the system viewer in a new tab.
  test('pdf-kaart op een iPhone: klik opent de pdf direct in een nieuw tabblad', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.addInitScript(() => {
      const nav = Object.getPrototypeOf(navigator);
      Object.defineProperty(nav, 'platform', { get: () => 'iPhone' });
      Object.defineProperty(nav, 'maxTouchPoints', { get: () => 5 });
      Object.defineProperty(nav, 'pdfViewerEnabled', { get: () => true });
      const opened: string[] = [];
      (window as unknown as { __opened: string[] }).__opened = opened;
      window.open = (url) => {
        opened.push(String(url));
        return null;
      };
    });
    await page.goto('/nog-te-doen');
    const card = page.locator(`nldd-card[data-card-id="${dbId('media')}"]`);
    await expect(card).toBeVisible();
    await card.getByRole('button', { name: /notulen\.pdf openen/i }).click();
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { __opened: string[] }).__opened))
      .toEqual([expect.stringMatching(/\/api\/mm\/file\/media-pdf\/notulen\.pdf/)]);
    await expect(page.locator('nldd-window[accessible-label^="PDF-voorvertoning"]')).toHaveCount(0);
  });

  test('smalle viewport (500x900): kaart heeft geen horizontal-overflow', async ({ page }) => {
    await page.setViewportSize({ width: 500, height: 900 });
    // Navigate again after viewport change so the layout recalculates from scratch.
    await page.goto('/nog-te-doen');
    const card = page.locator(`nldd-card[data-card-id="${dbId('narrow')}"]`);
    await expect(card).toBeVisible();
    const overflow = await card.evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  });
});
