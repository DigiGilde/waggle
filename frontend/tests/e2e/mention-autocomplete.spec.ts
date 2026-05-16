/**
 * E2E for the @-mention autocomplete in the reply-composer (issue #139).
 *
 * The e2e backend has no connected Mattermost account, so the real
 * /mention-candidates endpoint would 404. We stub it via page.route so the
 * test exercises the full frontend flow: trigger `@`, debounced fetch,
 * dropdown render with avatar+name, keyboard/mouse selection, and the
 * literal `@username ` insertion that MM parses server-side.
 */
import { expect, test } from '@playwright/test';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { findCardIdBySourceId, login } from './fixtures/login';

test('@ in reply-composer opens a channel-scoped dropdown and inserts @username', async ({
  page,
}) => {
  await login(page);

  const sourceId = 'e2e-src-mention-' + process.pid;
  const bundleCardId = 'e2e-card-mention-' + process.pid;
  const now = new Date().toISOString();

  const bundle = {
    format_version: 1,
    exported_at: now,
    encrypted: false,
    data: {
      cards: [
        {
          id: bundleCardId,
          source: 'mattermost',
          source_id: sourceId,
          track: 'reading_list',
          started_at: null,
          completed_at: null,
          position: 100,
          bubble_up_at: null,
          viewed_at: null,
          source_data: {
            post_id: 'e2e-post-mention-' + process.pid,
            channel_id: 'ch1',
            channel_name: 'town-square',
            team_name: 'team1',
            permalink: 'https://example.com/team1/pl/post-mention',
            author_id: 'u1',
            author_username: 'poster',
            author_display_name: 'Post Author',
            message: 'Een bericht om op te reageren.',
            posted_at: now,
            thread_root_id: null,
          },
          notes: '',
          created_at: now,
          updated_at: now,
        },
      ],
      settings: {
        sync_interval_seconds: 300,
        theme: 'system',
        open_links_in_desktop_app: false,
      },
    },
  };

  const tmpFile = path.join(os.tmpdir(), `waggle-e2e-mention-${process.pid}.json`);
  await fs.writeFile(tmpFile, JSON.stringify(bundle));

  // Stub the channel-scoped mention-candidates endpoint.
  await page.route('**/api/mm/cards/*/mention-candidates*', async (route) => {
    const url = new URL(route.request().url());
    const q = url.searchParams.get('q') ?? '';
    const alice = {
      id: 'mm-alice',
      username: 'alice',
      display_name: 'Alice Anderson',
      avatar_version: 1700000000000,
    };
    const bob = { id: 'mm-bob', username: 'bob', display_name: 'Bob Brown', avatar_version: 0 };
    // Bare `@` -> channel members (recent-prefill); a query -> autocomplete.
    await route.fulfill({ json: { users: q ? [alice, bob] : [bob, alice] } });
  });
  // Avoid a real avatar proxy round-trip; serve a valid 1x1 PNG so the
  // <img> loads (an empty body would fire `error` -> initials fallback).
  const onePxPng = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAeImBZsAAAAASUVORK5CYII=',
    'base64',
  );
  await page.route('**/api/mm/avatar/**', (route) =>
    route.fulfill({ status: 200, contentType: 'image/png', body: onePxPng }),
  );

  try {
    await page.goto('/instellingen');
    await page.getByRole('heading', { name: 'Mijn data' }).scrollIntoViewIfNeeded();

    const fileInput = page.getByLabel(/bestand selecteren/i);
    await fileInput.setInputFiles(tmpFile);
    await page.getByRole('radio', { name: /samenvoegen/i }).check();
    await page.getByRole('button', { name: /start import/i }).first().click();
    await expect(
      page.getByRole('status').filter({ hasText: /voorvertoning geladen/i }),
    ).toBeVisible({ timeout: 10_000 });
    await page.getByRole('button', { name: /importeer/i }).click();
    await expect(
      page.getByRole('status').filter({ hasText: /import voltooid/i }),
    ).toBeVisible({ timeout: 10_000 });

    const dbCardId = await findCardIdBySourceId(page.context().request, sourceId);
    await page.goto('/leeslijst');
    const card = page.locator(`nldd-card[data-card-id="${dbCardId}"]`);
    await expect(card).toBeVisible();
    await card.click();

    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();

    // Reply composer is shown by default for MM cards. Focus its editor.
    const replyEditor = dialog
      .locator('[contenteditable="true"]')
      .filter({ hasNot: page.locator('blockquote') })
      .last();
    await replyEditor.click();
    await page.keyboard.type('hoi @al');

    // Dropdown opens (rendered into document.body, outside the dialog).
    const dropdown = page.locator('[role="listbox"][aria-label="Mention-suggesties"]');
    await expect(dropdown).toBeVisible({ timeout: 5_000 });

    const options = dropdown.locator('[role="option"]');
    await expect(options).toHaveCount(2);
    await expect(options.first()).toContainText('Alice Anderson');
    await expect(options.first()).toContainText('@alice');

    // Avatar uses the ?v= cache-buster.
    const avatarSrc = await dropdown.locator('img').first().getAttribute('src');
    expect(avatarSrc).toBe('/api/mm/avatar/mm-alice?v=1700000000000');

    // Pick the first suggestion with Enter.
    await page.keyboard.press('Enter');
    await expect(dropdown).toBeHidden();
    await expect(replyEditor).toContainText('hoi @alice');

    // #4: a space in the query keeps the dropdown open so a full name
    // ("anne schuth") can disambiguate same-first-name colleagues.
    await page.keyboard.type(' @anne schuth');
    await expect(dropdown).toBeVisible({ timeout: 5_000 });
    await expect(dropdown.locator('[role="option"]').first()).toContainText(
      'Alice Anderson',
    );

    // #6: a pointerdown outside the editor + dropdown dismisses it
    // (without closing the modal).
    await dialog.getByRole('heading').first().click();
    await expect(dropdown).toBeHidden();
    await expect(dialog).toBeVisible();

    // #7: a bare `@` prefills channel members; the previously picked alice
    // (recorded recent) is ordered ahead of MM's order (which lists bob first).
    await replyEditor.click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type(' @');
    await expect(dropdown).toBeVisible({ timeout: 5_000 });
    const prefill = dropdown.locator('[role="option"]');
    await expect(prefill).toHaveCount(2);
    await expect(prefill.first()).toContainText('Alice Anderson');
  } finally {
    await fs.unlink(tmpFile).catch(() => undefined);
  }
});
