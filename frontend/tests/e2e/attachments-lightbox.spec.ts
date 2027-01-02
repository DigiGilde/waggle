import { expect, test } from './fixtures/stack';

import { MAX_VISIBLE_ATTACHMENTS } from '../../src/components/attachments/attachmentLimits';
import { stubCardContent, type CardContentOverrides } from './fixtures/cardContent';
import { login } from './fixtures/login';


const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
const PNG_BUFFER = Buffer.from(PNG_BASE64, 'base64');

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
}

function makeImageAttachments(n: number, prefix: string): AttachmentSeed[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `${prefix}-img-${i}`,
    name: `image-${i}.png`,
    mime_type: 'image/png',
    kind: 'image' as const,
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
    started_at: now,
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

// Bundle ids -> DB UUIDs lookup; populated by seedAllCards. Tests should use
// dbId() to drive locators because the import-service generates fresh UUIDs.
const BUNDLE_CARD_IDS = ['lb5', 'lb3a', 'lb3b', 'lb12', 'lbe', 'lbo', 'lbn'] as const;
const cardIdMap = new Map<string, string>();

function dbId(bundleId: string): string {
  const id = cardIdMap.get(bundleId);
  if (!id) {
    throw new Error(`cardIdMap not yet populated for ${bundleId} - call seedAllCards first`);
  }
  return id;
}

async function seedAllCards(request: import('@playwright/test').APIRequestContext): Promise<void> {
  const loginResp = await request.post(`/api/auth/login`, {
    headers: { 'Content-Type': 'application/json' },
  });
  if (!loginResp.ok()) {
    throw new Error(`Login failed: ${loginResp.status()} ${await loginResp.text()}`);
  }

  const setCookie = loginResp.headers()['set-cookie'] ?? '';
  const sessionCookie = setCookie.split(';')[0];

  const bundle = {
    format_version: 1,
    exported_at: new Date().toISOString(),
    encrypted: false,
    data: {
      cards: [
        makeCard({ id: 'lb5',  attachments: makeImageAttachments(5,  'lb5'),  message: '5 images lightbox' }),
        makeCard({ id: 'lb3a', attachments: makeImageAttachments(3,  'lb3a'), message: '3 images arrow right wrap' }),
        makeCard({ id: 'lb3b', attachments: makeImageAttachments(3,  'lb3b'), message: '3 images arrow left wrap' }),
        makeCard({ id: 'lb12', attachments: makeImageAttachments(12, 'lb12'), message: '12 images plus-chip' }),
        makeCard({ id: 'lbe',  attachments: makeImageAttachments(3,  'lbe'),  message: '3 images escape close' }),
        makeCard({ id: 'lbo',  attachments: makeImageAttachments(3,  'lbo'),  message: '3 images overlay close' }),
        makeCard({ id: 'lbn',  attachments: makeImageAttachments(3,  'lbn'),  message: '3 images next button' }),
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
}

// Wipes seeded cards so this spec doesn't pollute the shared test DB.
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

test.describe('ImageLightbox carousel flow', () => {
  test.beforeAll(async ({ request }) => {
    await seedAllCards(request);
  });

  test.afterAll(async ({ request }) => {
    await wipeAllCards(request);
  });

  test.beforeEach(async ({ page }) => {
    await stubCardContent(page, CARD_CONTENT);
    await page.route('**/api/mm/file/**', (route) =>
      route.fulfill({ contentType: 'image/png', body: PNG_BUFFER }),
    );
    await page.route('**/api/accounts', (route) =>
      route.fulfill({ contentType: 'application/json', body: FAKE_ACCOUNTS }),
    );
    // hints_seen is not decoration: without it every hint reads as unseen, so the
    // onboarding tour runs through this whole file - a coach-mark that competes
    // for the focus these tests assert on, and a demo card in the list.
    await page.route('**/api/settings', (route) =>
      route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({
          sync_interval_seconds: 600,
          theme: 'dark',
          open_links_in_desktop_app: false,
          shortcuts_enabled: true,
          hints_seen: ['hint.token.v1', 'hint.retention.v1', 'hint.inbox-tour.v1'],
        }),
      }),
    );
    // Mint a dev-session cookie via the API helper; Phase 3 removed the
    // password form from Login.vue so we cannot fill it from the page anymore.
    await login(page);
  });

  test('click third thumb opens lightbox at image #3 (3 / 5)', async ({ page }) => {
    const card = page.locator(`nldd-card[data-card-id="${dbId('lb5')}"]`);
    await expect(card).toBeVisible();

    const thumbs = card.getByRole('button', { name: /vergroten/i });
    await thumbs.nth(2).click();

    const dialog = page.getByRole('dialog', { name: /afbeeldingsvoorvertoning/i });
    await expect(dialog).toBeVisible();
    await expect(dialog.locator('span[aria-live="polite"]')).toHaveText('3 / 5');
  });

  test('ArrowRight navigates and wraps from last to first', async ({ page }) => {
    const card = page.locator(`nldd-card[data-card-id="${dbId('lb3a')}"]`);
    await expect(card).toBeVisible();

    const thumbs = card.getByRole('button', { name: /vergroten/i });
    await thumbs.nth(0).click();

    const dialog = page.getByRole('dialog', { name: /afbeeldingsvoorvertoning/i });
    await expect(dialog).toBeVisible();
    await expect(dialog.locator('span[aria-live="polite"]')).toHaveText('1 / 3');

    await page.keyboard.press('ArrowRight');
    await expect(dialog.locator('span[aria-live="polite"]')).toHaveText('2 / 3');

    await page.keyboard.press('ArrowRight');
    await expect(dialog.locator('span[aria-live="polite"]')).toHaveText('3 / 3');

    await page.keyboard.press('ArrowRight');
    await expect(dialog.locator('span[aria-live="polite"]')).toHaveText('1 / 3');
  });

  test('ArrowLeft wraps from first to last', async ({ page }) => {
    const card = page.locator(`nldd-card[data-card-id="${dbId('lb3b')}"]`);
    await expect(card).toBeVisible();

    const thumbs = card.getByRole('button', { name: /vergroten/i });
    await thumbs.nth(0).click();

    const dialog = page.getByRole('dialog', { name: /afbeeldingsvoorvertoning/i });
    await expect(dialog).toBeVisible();
    await expect(dialog.locator('span[aria-live="polite"]')).toHaveText('1 / 3');

    await page.keyboard.press('ArrowLeft');
    await expect(dialog.locator('span[aria-live="polite"]')).toHaveText('3 / 3');
  });

  test('+N chip opens lightbox at first hidden image', async ({ page }) => {
    const card = page.locator(`nldd-card[data-card-id="${dbId('lb12')}"]`);
    await expect(card).toBeVisible();

    await card.getByRole('button', { name: /verborgen afbeeldingen/i }).click();

    const dialog = page.getByRole('dialog', { name: /afbeeldingsvoorvertoning/i });
    await expect(dialog).toBeVisible();
    // visibleImages = MAX_VISIBLE_ATTACHMENTS - 1 = 7, so +N opens at index 7 (human: 8 / 12)
    await expect(dialog.locator('span[aria-live="polite"]')).toHaveText(`${MAX_VISIBLE_ATTACHMENTS} / 12`);
  });

  test('Escape closes lightbox and restores focus to clicked thumb', async ({ page }) => {
    const card = page.locator(`nldd-card[data-card-id="${dbId('lbe')}"]`);
    await expect(card).toBeVisible();

    const thumbs = card.getByRole('button', { name: /vergroten/i });
    const firstThumb = thumbs.nth(0);
    await firstThumb.click();

    const dialog = page.getByRole('dialog', { name: /afbeeldingsvoorvertoning/i });
    await expect(dialog).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(dialog).not.toBeVisible();

    // Focus restoration uses queueMicrotask - allow a brief moment for it to settle.
    await page.waitForTimeout(50);
    await expect(firstThumb).toBeFocused();
  });

  test('clicking the overlay closes the lightbox', async ({ page }) => {
    const card = page.locator(`nldd-card[data-card-id="${dbId('lbo')}"]`);
    await expect(card).toBeVisible();

    const thumbs = card.getByRole('button', { name: /vergroten/i });
    await thumbs.nth(0).click();

    const dialog = page.getByRole('dialog', { name: /afbeeldingsvoorvertoning/i });
    await expect(dialog).toBeVisible();

    // Click a corner of the overlay (outside the image which has @click.stop).
    await dialog.click({ position: { x: 10, y: 10 } });
    await expect(dialog).not.toBeVisible();
  });

  test('next-button click navigates to next image', async ({ page }) => {
    const card = page.locator(`nldd-card[data-card-id="${dbId('lbn')}"]`);
    await expect(card).toBeVisible();

    const thumbs = card.getByRole('button', { name: /vergroten/i });
    await thumbs.nth(0).click();

    const dialog = page.getByRole('dialog', { name: /afbeeldingsvoorvertoning/i });
    await expect(dialog).toBeVisible();
    await expect(dialog.locator('span[aria-live="polite"]')).toHaveText('1 / 3');

    await dialog.getByRole('button', { name: /volgende afbeelding/i }).click();
    await expect(dialog.locator('span[aria-live="polite"]')).toHaveText('2 / 3');
  });
});
