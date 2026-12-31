/** A link from outside Waggle to one concept, also when signed out. */
import type { Page } from '@playwright/test';

import { login } from './fixtures/login';
import { expect, test } from './fixtures/stack';

async function createConcept(page: Page, content: string): Promise<string> {
  const resp = await page.request.post('/api/new-message-draft', { data: { content } });
  expect(resp.status()).toBe(201);
  return ((await resp.json()) as { id: string }).id;
}

// Without a linked server the composer asks for one instead of showing the text.
async function linkAccount(page: Page): Promise<void> {
  await page.route('**/api/accounts', (route) =>
    route.fulfill({
      json: {
        accounts: [
          {
            id: crypto.randomUUID(),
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
    }),
  );
}

const editor = (page: Page) =>
  page.getByTestId('compose-fields').locator('[contenteditable="true"]').last();

test.beforeEach(({ page }) => linkAccount(page));

test('a concept link opens the concept once', async ({ page }) => {
  await login(page);
  const text = `Inzicht via een link ${crypto.randomUUID()}`;
  const id = await createConcept(page, text);

  await page.goto(`/concept-berichten?bericht=${id}`);
  await expect(editor(page)).toHaveText(text);
  await expect(page).toHaveURL('/concept-berichten');

  await page.reload();
  await expect(page.getByRole('article').filter({ hasText: text })).toBeVisible();
  await expect(page.getByTestId('compose-fields')).toBeHidden();
});

test('a concept link survives signing in', async ({ page }) => {
  await login(page);
  const text = `Inzicht na inloggen ${crypto.randomUUID()}`;
  const id = await createConcept(page, text);
  await page.context().clearCookies();

  await page.goto(`/concept-berichten?bericht=${id}`);
  await expect(page).toHaveURL('/inloggen');

  expect((await page.request.post('/api/auth/login')).ok()).toBe(true);
  await page.goto('/');
  await expect(editor(page)).toHaveText(text);
});
