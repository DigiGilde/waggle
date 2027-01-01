/**
 * E2E for the ~channel typeahead. The endpoint is shared with @-mentions and
 * branches on `kind`, so the stubs below branch on it too.
 */
import { expect, test } from './fixtures/stack';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { stubCardContent } from './fixtures/cardContent';
import { findCardIdBySourceId, login } from './fixtures/login';
import { messagePage } from './fixtures/page';
import { letTypeaheadTakeKeys } from './fixtures/typeahead';
import type { Locator } from '@playwright/test';

/** The icon names in one row, read off the element property or attribute. */
function iconNames(row: Locator): Promise<string[]> {
  return row.evaluate((li) =>
    [...li.querySelectorAll('nldd-icon')].map(
      (el) => (el as HTMLElement & { icon?: string }).icon ?? el.getAttribute('icon') ?? '',
    ),
  );
}

test('~ in reply-composer inserts ~slug in-team and a URL cross-team', async ({ page }) => {
  await login(page);

  const sourceId = 'e2e-src-channel-' + process.pid;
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
            post_id: 'e2e-post-channel-' + process.pid,
            channel_id: 'ch1',
            channel_name: 'town-square',
            permalink: 'https://example.com/team1/pl/post-channel',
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

  const tmpFile = path.join(os.tmpdir(), `waggle-e2e-channel-${process.pid}.json`);
  await fs.writeFile(tmpFile, JSON.stringify(bundle));

  await stubCardContent(page, {
    [sourceId]: {
      message: 'Een bericht om op te reageren.',
      author_display_name: 'Post Author',
      channel_display_name: 'town-square',
      team_name: 'team1',
    },
  });

  await page.route('**/api/mm/cards/*/mention-candidates*', async (route) => {
    const body = route.request().postDataJSON() as { kind?: string; q?: string } | null;
    const kind = body?.kind ?? 'user';
    if (kind === 'channel') {
      const algemeen = {
        id: 'c1',
        display_name: 'Algemeen',
        type: 'O',
        same_team: true,
        team_display_name: '',
        reference: '~algemeen',
      };
      const directie = {
        id: 'c2',
        display_name: 'Directie',
        type: 'P',
        same_team: false,
        team_display_name: 'Ander Team',
        reference: 'https://example.com/team2/channels/directie',
      };
      // Bare `~` lists directie first, so hoisting a recent algemeen shows.
      const q = body?.q ?? '';
      await route.fulfill({
        json: { users: [], channels: q ? [algemeen, directie] : [directie, algemeen] },
      });
      return;
    }
    await route.fulfill({ json: { users: [], channels: [] } });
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

    const replyEditor = opened
      .locator('[contenteditable="true"]')
      .filter({ hasNot: page.locator('blockquote') })
      .last();
    await replyEditor.click();

    const dropdown = opened.getByRole('listbox', { name: 'Suggesties' });

    // #1: `~alg` opens the channel list.
    await page.keyboard.type('hoi ~alg');
    await expect(dropdown).toBeVisible({ timeout: 5_000 });
    const options = dropdown.getByRole('option');
    await expect(options).toHaveCount(2);
    await expect(options.first()).toContainText('Algemeen');
    await expect(options.first()).toContainText('~algemeen');
    await expect(options.nth(1)).toContainText('Directie');
    // The cross-team row says in words that it inserts a link.
    await expect(options.nth(1)).toContainText('Ander Team, voegt een link in');
    expect(await iconNames(options.first())).toEqual(['globe']);
    expect(await iconNames(options.nth(1))).toEqual(['lock-closed']);

    // #2: Enter inserts the literal ~slug (plus trailing space).
    await letTypeaheadTakeKeys(page);
    await page.keyboard.press('Enter');
    await expect(dropdown).toBeHidden();
    await expect(replyEditor).toContainText('hoi ~algemeen');

    // #3: clicking a row commits that row, not the keyboard-selected one. The
    // parent resolves a clicked item by identity, and a mismatch is silent.
    await page.keyboard.type(' ~alg');
    await expect(dropdown).toBeVisible({ timeout: 5_000 });
    await expect(options).toHaveCount(2);
    await letTypeaheadTakeKeys(page);
    await page.keyboard.press('ArrowDown'); // moves keyboard selection to row 2 (Directie)
    await options.first().click(); // but click row 1 (Algemeen)
    await expect(dropdown).toBeHidden();
    await expect(replyEditor).toContainText('hoi ~algemeen ~algemeen');
    await expect(replyEditor).not.toContainText('~directie');

    // #4: a bare `~` opens the list, with the previously picked algemeen
    // hoisted above the server's order.
    await page.keyboard.press('Control+End');
    await page.keyboard.type(' ~');
    await expect(dropdown).toBeVisible({ timeout: 5_000 });
    await expect(options).toHaveCount(2);
    await expect(options.first()).toContainText('~algemeen');

    // #5: the cross-team row inserts its URL; `~directie` would resolve against
    // the reader's own team, or against nothing at all.
    await letTypeaheadTakeKeys(page);
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(dropdown).toBeHidden();
    await expect(replyEditor).toContainText('https://example.com/team2/channels/directie');
    await expect(replyEditor).not.toContainText('~directie');

    // #6: the second `~` of `~~strikethrough~~` closes the list again - `~` is
    // outside the slug charset. expect().not.toBeVisible() polls for seconds
    // and would pass on a slow close, so snapshot it instead.
    await page.keyboard.type('~');
    await expect(dropdown).toBeVisible({ timeout: 5_000 });
    await page.keyboard.type('~');
    await page.waitForTimeout(300);
    expect(await dropdown.isVisible()).toBe(false);

    // #7: a capital opens the list too - the search matches display names,
    // which the slug it inserts does not have to look like.
    await page.keyboard.type(' ~Alg');
    await expect(dropdown).toBeVisible({ timeout: 5_000 });
    await page.keyboard.press('Escape');
  } finally {
    await fs.unlink(tmpFile).catch(() => undefined);
  }
});

test('in the new-message composer ~ works without a target and @ does not', async ({ page }) => {
  await login(page);

  // The e2e backend has no Mattermost account, and without one the composer
  // shows its "koppel eerst een account" notice instead of the editor.
  await page.route('**/api/accounts', async (route) => {
    await route.fulfill({
      json: {
        accounts: [
          {
            id: 'acc-e2e',
            provider: 'mattermost',
            connected: true,
            base_url: 'https://mm.example.com',
            label: 'MM',
            status: 'ok',
            status_detail: null,
            username: 'me',
            last_verified_at: null,
          },
        ],
      },
    });
  });
  // Keep the autosaved concept out of the database this worker shares.
  await page.route('**/api/new-message-draft**', async (route) => {
    await route.fulfill({ json: { id: 'e2e-nmd', files: [] } });
  });
  // Without a target every channel is in "another team", so each row inserts a URL.
  await page.route('**/api/mm/mention-candidates**', async (route) => {
    const body = route.request().postDataJSON() as { kind?: string } | null;
    if ((body?.kind ?? 'user') === 'channel') {
      await route.fulfill({
        json: {
          users: [],
          channels: [
            {
              id: 'c1',
              display_name: 'Algemeen',
              type: 'O',
              same_team: false,
              team_display_name: 'Team Een',
              reference: 'https://mm.example.com/team1/channels/algemeen',
            },
          ],
        },
      });
      return;
    }
    await route.fulfill({ json: { users: [], channels: [] } });
  });

  await page.goto('/nog-te-doen');
  await page.keyboard.press('c');
  const dialog = page.locator('nldd-window');
  await expect(dialog).toContainText('Nieuw bericht');

  const editor = dialog.locator('[contenteditable="true"]').last();
  await editor.click();

  const hint = 'Kies eerst een kanaal bij Aan';
  const channelList = dialog.getByRole('listbox', { name: 'Suggesties' });
  // An empty list is a status message in the list's place, not a listbox.
  const mentionList = dialog.locator('.cm-nldd-typeahead-empty');

  // `~` searches every team, so it offers candidates with "Aan" still empty. A
  // momentary snapshot for the hint: not.toContainText polls and would pass
  // merely because the render is slow.
  await page.keyboard.type('~alg');
  await expect(channelList).toContainText('Algemeen', { timeout: 5_000 });
  expect(await channelList.textContent()).not.toContain(hint);

  // Enter inserts the URL: with no target, no channel is in "this team".
  await letTypeaheadTakeKeys(page);
  await page.keyboard.press('Enter');
  await expect(editor).toContainText('https://mm.example.com/team1/channels/algemeen');

  // `@` still needs a channel to resolve members against, so it keeps the hint.
  await page.keyboard.type('@');
  await expect(mentionList).toContainText(hint, { timeout: 5_000 });
  // The element inserts that message already filled; the live region reads it.
  await expect(dialog.locator('.cm-nldd-typeahead-status')).toHaveText(hint);
  await page.keyboard.type('no');
  await expect(mentionList).toContainText(hint);
  expect(await mentionList.textContent()).not.toContain('Begin met typen');

  await page.keyboard.press('Escape');
});
