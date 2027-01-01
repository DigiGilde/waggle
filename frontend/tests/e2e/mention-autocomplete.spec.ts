/**
 * E2E for the @-mention autocomplete in the reply-composer (issue #139).
 *
 * The e2e backend has no connected Mattermost account, so the real
 * /mention-candidates endpoint would 404. We stub it via page.route so the
 * test exercises the full frontend flow: trigger `@`, fetch, the editor's
 * typeahead list with initials+name (no connected account in e2e, so no
 * avatar proxy), keyboard/mouse selection, and the literal `@username `
 * insertion that MM parses server-side.
 */
import { expect, test } from './fixtures/stack';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { stubCardContent } from './fixtures/cardContent';
import { findCardIdBySourceId, login } from './fixtures/login';
import { messagePage } from './fixtures/page';
import { letTypeaheadTakeKeys } from './fixtures/typeahead';

test('@ in reply-composer opens a channel-scoped dropdown and inserts @username', async ({
  page,
}) => {
  await login(page);

  const sourceId = 'e2e-src-mention-' + process.pid;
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
            post_id: 'e2e-post-mention-' + process.pid,
            channel_id: 'ch1',
            channel_name: 'town-square',
            permalink: 'https://example.com/team1/pl/post-mention',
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

  await stubCardContent(page, {
    [sourceId]: {
      message: 'Waar reageer ik op?',
      author_display_name: 'Sam Bakker',
      channel_display_name: 'town-square',
      team_name: 'team1',
    },
  });

  // Stub the channel-scoped mention-candidates endpoint.
  const asked: string[] = [];
  await page.route('**/api/mm/cards/*/mention-candidates*', async (route) => {
    // POST body carries the typed prefix (kept out of access logs).
    const q = (route.request().postDataJSON() as { q?: string } | null)?.q ?? '';
    asked.push(q);
    if (q === 'evil') {
      // Display names come from Mattermost and are untrusted.
      const evil = {
        id: 'mm-evil',
        username: 'evil',
        display_name: '<img src=x onerror="window.__xss=1">Evil',
        avatar_version: 0,
      };
      await route.fulfill({ json: { users: [evil] } });
      return;
    }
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
    await card.click();

    const opened = messagePage(page);
    await expect(opened).toBeVisible();

    // Reply composer is shown by default for MM cards. Focus its editor.
    const replyEditor = opened
      .locator('[contenteditable="true"]')
      .filter({ hasNot: page.locator('blockquote') })
      .last();
    await replyEditor.click();
    await page.keyboard.type('hoi @al');

    // The editor's own list, in the top layer so nothing clips it.
    const dropdown = opened.getByRole('listbox', { name: 'Suggesties' });
    await expect(dropdown).toBeVisible({ timeout: 5_000 });

    const options = dropdown.getByRole('option');
    await expect(options).toHaveCount(2);
    // The count reaches a screen reader through the editor's own live region.
    await expect(opened.locator('.cm-nldd-typeahead-status')).toHaveText('2 resultaten');
    await expect(options.first()).toContainText('Alice Anderson');
    await expect(options.first().locator('.cm-completionLabel')).toHaveText('@alice');
    await expect(options.first().locator('.cm-completionDetail')).toHaveText('Alice Anderson');

    // No connected Mattermost account in the e2e env, so the avatar proxy is
    // unaddressable (it needs account_id) and the row shows initials, taken from
    // the display name.
    const avatar = options.first().locator('nldd-avatar');
    await expect(avatar).not.toHaveAttribute('src');
    await expect(avatar.locator('.avatar__initials')).toHaveText('AA');

    // Pick the first suggestion with Enter.
    await letTypeaheadTakeKeys(page);
    await page.keyboard.press('Enter');
    await expect(dropdown).toBeHidden();
    await expect(replyEditor).toContainText('hoi @alice');

    // #4: a space in the query keeps the dropdown open so a full name
    // ("anne schuth") can disambiguate same-first-name colleagues.
    await page.keyboard.type(' @anne schuth');
    await expect(dropdown).toBeVisible({ timeout: 5_000 });
    await expect(dropdown.getByRole('option').first()).toContainText('Alice Anderson');
    expect(asked).toContain('anne schuth');

    // #6: a pointerdown outside the editor + dropdown dismisses it
    // (without leaving the message).
    await opened.getByRole('heading').first().click();
    await expect(dropdown).toBeHidden();
    await expect(opened).toBeVisible();

    // #7: a bare `@` prefills channel members; the previously picked alice
    // (recorded recent) is ordered ahead of MM's order (which lists bob first).
    await replyEditor.click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type(' @');
    await expect(dropdown).toBeVisible({ timeout: 5_000 });
    const prefill = dropdown.getByRole('option');
    await expect(prefill).toHaveCount(2);
    await expect(prefill.first()).toContainText('Alice Anderson');

    // Tab picks the highlighted row too, as Enter does.
    await letTypeaheadTakeKeys(page);
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Tab');
    await expect(dropdown).toBeHidden();
    await expect(replyEditor).toContainText('@bob');

    // An accented name reaches the source whole.
    await page.keyboard.type(' @josé');
    await expect(dropdown).toBeVisible({ timeout: 5_000 });
    expect(asked).toContain('josé');

    // Escape closes the list and nothing else: the message stays, the text too.
    await page.keyboard.press('Escape');
    await expect(dropdown).toBeHidden();
    await expect(opened).toBeVisible();
    await expect(replyEditor).toContainText('@josé');

    // A display name is shown as text, never parsed as markup.
    await page.keyboard.type(' @evil');
    await expect(dropdown.getByRole('option')).toContainText('<img src=x');
    await expect(dropdown.locator('img')).toHaveCount(0);
    await letTypeaheadTakeKeys(page);
    await page.keyboard.press('Enter');
    await expect(replyEditor).toContainText('@evil');
    expect(await page.evaluate(() => (window as { __xss?: number }).__xss)).toBeUndefined();
  } finally {
    await fs.unlink(tmpFile).catch(() => undefined);
  }
});
