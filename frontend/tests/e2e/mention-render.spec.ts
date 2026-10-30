/**
 * E2E for rendering @-mentions in a displayed MM message (issue #164).
 *
 * The e2e backend has no connected Mattermost account, so the real
 * /resolve-mentions endpoint would 404. We stub it via page.route and assert
 * the full frontend flow: the message body scans its `@username` tokens,
 * a resolved one becomes a clickable name that opens a profile card, an
 * unknown user stays literal, and @here is recognizable but non-interactive.
 */
import { expect, test } from './fixtures/stack';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { stubCardContent } from './fixtures/cardContent';
import { findCardIdBySourceId, login } from './fixtures/login';

test('a resolved @-mention opens a profile card; unknown literal; @here recognizable', async ({
  page,
}) => {
  await login(page);

  const sourceId = 'e2e-src-mrender-' + process.pid;
  const bundleCardId = crypto.randomUUID();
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
            post_id: 'e2e-post-mrender-' + process.pid,
            channel_id: 'ch1',
            channel_name: 'town-square',
            permalink: 'https://example.com/team1/pl/post-mrender',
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

  const tmpFile = path.join(os.tmpdir(), `waggle-e2e-mrender-${process.pid}.json`);
  await fs.writeFile(tmpFile, JSON.stringify(bundle));

  // The message the mentions live in: @alice at the start (boundary `^`), an
  // unknown user that must stay literal, and @here (recognizable but
  // non-interactive).
  await stubCardContent(page, {
    [sourceId]: {
      message: '@alice hoi! cc @ghost en @here',
      author_display_name: 'Sam Bakker',
      channel_display_name: 'town-square',
      team_name: 'team1',
    },
  });

  // Stub the channel-scoped resolution endpoint: alice is a channel member,
  // ghost is not (absent from the map -> stays literal).
  await page.route('**/api/mm/resolve-mentions', async (route) => {
    await route.fulfill({
      json: {
        users: {
          alice: {
            user_id: 'mm-alice',
            username: 'alice',
            display_name: 'Alice Anderson',
            avatar_version: 0,
            position: 'Senior Engineer',
          },
        },
      },
    });
  });
  // The profile-card avatar would otherwise hit the real proxy.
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

    const fileInput = page.getByLabel('Exportbestand', { exact: true });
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

    // Resolved mention: a real <button> (keyboard/SR-operable) showing
    // the display name.
    const rowMention = card.locator('button.mm-mention[data-mm-user="alice"]');
    await expect(rowMention).toHaveText('@Alice Anderson');
    // @here is recognizable but non-interactive (separate class, no data).
    const special = card.locator('.mm-mention.mm-special');
    await expect(special).toHaveText('@here');
    await expect(special).toHaveCount(1);
    // Unknown user stays literal (not wrapped).
    await expect(card).toContainText('@ghost');
    await expect(card.locator('[data-mm-user="ghost"]')).toHaveCount(0);

    // Clicking the name opens the profile card (not the message link, and
    // not the card-detail modal - the mention click is isolated).
    await rowMention.click();
    const popover = page.getByRole('dialog', { name: 'Profiel van Alice Anderson' });
    await expect(popover).toBeVisible({ timeout: 5_000 });
    await expect(popover).toContainText('Alice Anderson');
    await expect(popover).toContainText('@alice');
    await expect(popover).toContainText('Senior Engineer');
    const mmLink = popover.getByRole('link', { name: /Open in Mattermost/i });
    await expect(mmLink).toHaveAttribute(
      'href',
      'https://example.com/team1/messages/@alice',
    );
    await expect(mmLink).toHaveAttribute('target', '_blank');
    // The card-detail modal did not open from the mention click.
    await expect(
      page.locator('nldd-window').filter({ hasText: 'Mijn notities' }),
    ).toHaveCount(0);

    // Its close button closes it and focus goes back to the mention, anchored
    // and as a bottom sheet on a phone.
    await popover.getByRole('button', { name: 'Sluiten', exact: true }).click();
    await expect(popover).toBeHidden();
    await expect(rowMention).toBeFocused();

    // A click outside dismisses it too.
    await rowMention.click();
    await expect(popover).toBeVisible();
    await page.mouse.click(5, 360);
    await expect(popover).toBeHidden();

    await page.setViewportSize({ width: 390, height: 844 });
    await rowMention.scrollIntoViewIfNeeded();
    await rowMention.click();
    await expect(popover).toBeVisible();
    await popover.getByRole('button', { name: 'Sluiten', exact: true }).click();
    await expect(popover).toBeHidden();
    await expect(rowMention).toBeFocused();
    await page.setViewportSize({ width: 1280, height: 720 });

    // Keyboard-operable (WCAG 2.1.1 / EN 301 549): focus the mention and
    // open it with Enter. It must open ONLY the profile card - the Enter
    // must not also bubble to the card and open the detail modal.
    await rowMention.focus();
    await expect(rowMention).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(popover).toBeVisible();
    await expect(
      page.locator('nldd-window').filter({ hasText: 'Mijn notities' }),
    ).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(popover).toBeHidden();

    // The special @here is not interactive.
    await special.click();
    await expect(
      page.getByRole('dialog', { name: /Profiel van/ }),
    ).toHaveCount(0);

    // Inside the card-detail modal, Escape closes only the profile card: the
    // modal's native <dialog> must not take the same key as its close request.
    // The non-interactive @here click above fell through to the card and
    // opened its modal.
    const modal = page.locator('nldd-window').filter({ hasText: 'Mijn notities' });
    await expect(modal).toBeVisible();
    const modalMention = modal.locator('button.mm-mention[data-mm-user="alice"]').first();
    await modalMention.click();
    await expect(popover).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(popover).toBeHidden();
    await expect(modal).toBeVisible();
    await expect(modalMention).toBeFocused();
  } finally {
    await fs.unlink(tmpFile).catch(() => undefined);
  }
});

test('"Stuur een bericht" on a profile card opens a new message to that person', async ({
  page,
}) => {
  const now = new Date().toISOString();
  const card = {
    id: 'e2e-dm-card-' + process.pid,
    account_id: 'a1',
    source: 'mattermost',
    source_id: 'e2e-dm-src-' + process.pid,
    track: 'reading_list',
    position: 100,
    started_at: null,
    completed_at: null,
    bubble_up_at: null,
    is_bubbled: false,
    viewed_at: null,
    cleanup_status: 'not_applicable',
    cleanup_attempts: 0,
    cleanup_last_error: null,
    cleanup_last_attempt_at: null,
    cleanup_scheduled_at: null,
    source_data: {
      post_id: 'e2e-dm-post-' + process.pid,
      channel_id: 'ch1',
      channel_name: 'town-square',
      permalink: 'https://example.com/team1/pl/post-dm',
      thread_root_id: null,
    },
    notes: '',
    created_at: now,
    updated_at: now,
  };
  // The e2e backend has no Mattermost account, and the button needs one.
  await page.route('**/api/accounts', (route) =>
    route.fulfill({
      json: {
        accounts: [
          {
            id: 'a1',
            provider: 'mattermost',
            label: 'Rijksoverheid',
            base_url: 'https://example.com',
            connected: true,
            status: 'ok',
            status_detail: null,
            username: 'sam',
            last_verified_at: now,
          },
        ],
      },
    }),
  );
  await page.route('**/api/cards/reading-list', (route) =>
    route.fulfill({ json: { items: [card], total: 1, has_more: false } }),
  );
  await stubCardContent(page, {
    [card.id]: {
      message: 'vraag voor @alice',
      author_display_name: 'Sam Bakker',
      channel_display_name: 'town-square',
      team_name: 'team1',
    },
  });
  // Card-addressed today; account + channel once mentions resolve in the Postvak.
  await page.route(/\/api\/mm\/(cards\/[^/]+\/)?resolve-mentions$/, (route) =>
    route.fulfill({
      json: {
        users: {
          alice: {
            user_id: 'mm-alice',
            username: 'alice',
            display_name: 'Alice Anderson',
            avatar_version: 0,
            position: '',
          },
        },
      },
    }),
  );
  await page.route('**/api/mm/avatar/**', (route) => route.fulfill({ status: 404 }));

  await login(page);
  await page.goto('/leeslijst');
  const mention = page.locator(
    `nldd-card[data-card-id="${card.id}"] button.mm-mention[data-mm-user="alice"]`,
  );
  await expect(mention).toHaveText('@Alice Anderson');
  await mention.click();
  const popover = page.getByRole('dialog', { name: 'Profiel van Alice Anderson' });
  await expect(popover).toBeVisible();

  await popover.getByTestId('mention-write-message').click();

  await expect(popover).toBeHidden();
  const composer = page.getByRole('dialog', { name: 'Nieuw bericht' });
  await expect(composer).toBeVisible();
  await expect(page.getByTestId('target-chip')).toContainText('Alice Anderson');
  // Addressed already, so the cursor goes straight to the message.
  await expect(page.getByRole('textbox', { name: 'Bericht' })).toBeFocused();
});
