/**
 * A reply typed in the Postvak inside the autosave's half second, then a
 * reload. The save is made while the page goes away, which `page.route` never
 * sees, so the concept goes to the real backend and needs a real account row.
 */
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { login } from './fixtures/login';
import { expect, test } from './fixtures/stack';

const ADD_ACCOUNT = resolve(dirname(fileURLToPath(import.meta.url)), 'fixtures/add-account.sh');

test('a reply typed just before a reload is still there afterwards', async ({
  page,
  stackUrl,
}, testInfo) => {
  await login(page);
  const accountId = randomUUID();
  // The name stack.ts gives this worker's database.
  const database = `waggle_e2e_${process.pid}_${testInfo.workerIndex}`;
  execFileSync('bash', [ADD_ACCOUNT, database, accountId]);
  const channelId = 'c'.repeat(26);
  const postId = 'p'.repeat(26);

  await page.route('**/api/mm/unread?*', (route) =>
    route.fulfill({
      json: {
        items: [
          {
            channel_id: channelId,
            channel_type: 'O',
            display_name: 'algemeen',
            team_id: 't1',
            team_name: 'rijk',
            unread_count: 1,
            mention_count: 0,
            muted: false,
            threads: [],
            priority: 'top',
            priority_source: 'default',
            participant_ids: [],
            last_activity_at: 1000,
          },
        ],
      },
    }),
  );
  await page.route(`**/api/mm/unread/channels/${channelId}/posts*`, (route) =>
    route.fulfill({
      json: {
        channel_id: channelId,
        unread_count: 1,
        unread_post_ids: [postId],
        messages: [
          {
            post_id: postId,
            message: 'hallo daar',
            author_id: 'u1',
            author_username: 'noor',
            author_display_name: 'Noor Visser',
            author_avatar_version: 0,
            posted_at: new Date(Date.now() - 300_000).toISOString(),
            is_root: true,
            is_saved: false,
            attachments: [],
            reactions: [],
            reply_count: 0,
          },
        ],
        current_user: { user_id: 'me', username: 'me', display_name: 'Ik', avatar_version: 0 },
      },
    }),
  );

  const editor = page.locator('[contenteditable]').first();
  async function openReply(): Promise<void> {
    const stored = page.waitForResponse('**/api/mm/reply-drafts?*');
    await page.getByRole('button', { name: /^algemeen,/ }).click();
    const message = page.locator(`li[data-post-id="${postId}"]`);
    await message.hover();
    await message.getByTestId('message-action-reply').click();
    await stored;
    await expect(editor).toBeVisible();
  }

  try {
    await page.goto('/');
    await openReply();
    // Typed, not fill(): in WebKit the editor hears about a fill only later.
    await editor.pressSequentially('laatste wóórden 🎉');
    await page.reload();
    await openReply();
    await expect(editor).toHaveText('laatste wóórden 🎉');

    // Again on the concept that is stored by now: updated, not doubled.
    await editor.press('End');
    await editor.pressSequentially(' en meer');
    await page.reload();
    await openReply();
    await expect(editor).toHaveText('laatste wóórden 🎉 en meer');
    const list = await page.request.get(
      `/api/mm/reply-drafts?account_id=${accountId}&root_id=${postId}`,
    );
    expect((await list.json()).items).toHaveLength(1);
  } finally {
    await page.request.delete(`/api/accounts/${accountId}`, {
      headers: { Origin: stackUrl },
    });
  }
});
