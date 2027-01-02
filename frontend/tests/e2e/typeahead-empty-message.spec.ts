/**
 * The "nothing found" message of the @ and ~ lists goes away once the text is no
 * longer a name being typed, so it never covers what follows.
 */
import type { Locator, Page } from '@playwright/test';

import { login } from './fixtures/login';
import { expect, test } from './fixtures/stack';
import { letTypeaheadTakeKeys } from './fixtures/typeahead';

const sam = { id: 'u1', username: 'sam', display_name: 'Sam Bakker', avatar_version: 0 };

async function openComposer(page: Page): Promise<{ editor: Locator; message: Locator; list: Locator }> {
  await page.route('**/api/accounts', (route) =>
    route.fulfill({
      json: {
        accounts: [
          {
            id: 'a1',
            provider: 'mattermost',
            label: 'MM',
            base_url: 'https://mm.example.com',
            connected: true,
            status: 'ok',
            status_detail: null,
            username: 'me',
            last_verified_at: null,
          },
        ],
      },
    }),
  );
  await page.route('**/api/mm/unread?*', (route) =>
    route.fulfill({
      json: {
        items: [
          {
            channel_id: 'ch-1',
            channel_type: 'O',
            display_name: 'algemeen',
            team_id: 't1',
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
  await page.route('**/api/mm/unread/channels/ch-1/posts*', (route) =>
    route.fulfill({
      json: {
        channel_id: 'ch-1',
        unread_count: 1,
        unread_post_ids: ['p1'],
        messages: [
          {
            post_id: 'p1',
            message: 'hallo daar',
            author_id: 'u1',
            author_username: 'sam',
            author_display_name: 'Sam Bakker',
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
  await page.route('**/api/mm/mention-candidates**', (route) => {
    const { q = '', kind } = route.request().postDataJSON() as { q?: string; kind?: string };
    const users = kind !== 'channel' && 'sam bakker'.startsWith(q.toLowerCase()) ? [sam] : [];
    return route.fulfill({ json: { users, channels: [] } });
  });

  await login(page);
  await page.goto('/');
  await page.getByRole('button', { name: /^algemeen,/ }).click();
  const post = page.locator('li[data-post-id="p1"]');
  await post.hover();
  await post.getByTestId('message-action-reply').click();
  const editor = page.locator('waggle-text-editor [contenteditable="true"]');
  await editor.click();
  return {
    editor,
    message: page.locator('.cm-nldd-typeahead-empty'),
    list: page.getByRole('listbox', { name: 'Suggesties' }),
  };
}

/** Not toBeHidden: it polls, and would pass on a message that lingers for a while. */
async function expectNoMessage(page: Page, message: Locator): Promise<void> {
  await page.waitForTimeout(400);
  expect(await message.count()).toBe(0);
}

for (const trigger of ['@', '~']) {
  for (const after of [' ', ', ', ':', ' is er morgen niet bij']) {
    test(`the message of ${trigger} closes after "${after}"`, async ({ page }) => {
      const { editor, message } = await openComposer(page);
      await page.keyboard.type(`${trigger}zzz`);
      await expect(message).toBeVisible();

      await page.keyboard.type(after, { delay: 40 });
      await expectNoMessage(page, message);
      await expect(editor).toContainText(`${trigger}zzz${after}`.trim());
    });
  }
}

test('no message over the text after a chosen name, and a full name still finds someone', async ({
  page,
}) => {
  const { editor, message, list } = await openComposer(page);
  await page.keyboard.type('@sa');
  await expect(list).toBeVisible();
  await letTypeaheadTakeKeys(page);
  await page.keyboard.press('Enter');
  await expect(editor).toContainText('@sam');

  await page.keyboard.type('komt');
  await expectNoMessage(page, message);

  await page.keyboard.type(' @sam bak');
  await expect(list.getByRole('option')).toContainText('Sam Bakker');
});

test('the message comes back when deleting makes it a name again', async ({ page }) => {
  const { message } = await openComposer(page);
  await page.keyboard.type('@zzz');
  await expect(message).toBeVisible();
  await page.keyboard.type(',');
  await expectNoMessage(page, message);

  await page.keyboard.press('Backspace');
  await expect(message).toBeVisible();
  await page.keyboard.press('Escape');
  await expectNoMessage(page, message);
});
