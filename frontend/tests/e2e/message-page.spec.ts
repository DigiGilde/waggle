import type { Page } from '@playwright/test';

import { ensureCardContentStub } from './fixtures/cardContent';
import { findCardIdBySourceId, login } from './fixtures/login';
import { mainPage, messagePage, scrollTop, sheet } from './fixtures/page';
import { expect, test } from './fixtures/stack';

const COUNT = 40;
const sourceId = (i: number) => `e2e-message-page-${process.pid}-${i}`;
const text = (i: number) => `Leesbericht nummer ${i}.`;
const message = (i: number) => `${text(i)}\n\n${'Een regel om de kaart hoogte te geven.\n\n'.repeat(3)}`;
const beside = (page: Page) => page.locator('nldd-page[slot="secondary-sidebar"][accessible-label="Nog te lezen"]');
const card = (page: Page, i: number) => mainPage(page).getByRole('article').filter({ hasText: text(i) });

async function seed(page: Page): Promise<void> {
  const now = new Date().toISOString();
  const resp = await page.context().request.post('/api/me/import', {
    data: {
      mode: 'replace',
      bundle: {
        format_version: 1,
        exported_at: now,
        encrypted: false,
        data: {
          cards: Array.from({ length: COUNT }, (_, i) => ({
            id: crypto.randomUUID(),
            source: 'mattermost',
            source_id: sourceId(i),
            track: 'reading_list',
            started_at: null,
            completed_at: null,
            position: (i + 1) * 100,
            bubble_up_at: null,
            viewed_at: null,
            source_data: {
              post_id: sourceId(i),
              channel_id: 'ch1',
              channel_name: 'tc',
              permalink: 'https://example.com/t/pl/p',
              thread_root_id: null,
            },
            notes: '',
            created_at: now,
            updated_at: now,
          })),
          settings: { sync_interval_seconds: 300, theme: 'system', open_links_in_desktop_app: false },
        },
      },
    },
  });
  expect(resp.ok(), await resp.text()).toBe(true);
  const stub = await ensureCardContentStub(page);
  for (let i = 0; i < COUNT; i++) {
    stub.set(sourceId(i), {
      message: message(i),
      author_display_name: `Lezer ${i}`,
      channel_display_name: 'tc',
      team_name: 't',
    });
  }
}

test.beforeEach(async ({ page }) => {
  await login(page);
  await seed(page);
});

for (const [size, viewport] of Object.entries({
  'a wide window': { width: 1440, height: 900 },
  '900 pixels': { width: 900, height: 900 },
  'a phone': { width: 393, height: 852 },
})) {
  test(`a message leads back to the same place in the list, in ${size}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto('/leeslijst');
    await card(page, 20).scrollIntoViewIfNeeded();
    const left = await scrollTop(page);
    expect(left).toBeGreaterThan(1000);

    await card(page, 20).getByText(text(20)).click();
    const opened = messagePage(page);
    await expect(opened.getByRole('heading', { level: 1, name: 'Bericht van Lezer 20' })).toBeFocused();
    await expect(page).toHaveURL(/\/leeslijst\/nog-te-lezen\/[0-9a-f-]{36}$/);
    expect(await scrollTop(page)).toBe(0);

    const back = opened.getByRole('button', { name: 'Nog te lezen', exact: true });
    if (viewport.width === 1440) {
      // The list stands beside it, with its category.
      await expect(back).toHaveCount(0);
      await page.getByRole('link', { name: /^Nog te lezen/ }).click();
    } else {
      await back.click();
    }
    await expect(opened).toHaveCount(0);
    await expect(card(page, 20)).toBeFocused();
    await expect.poll(() => scrollTop(page)).toBe(left);
  });
}

test('on a phone a message has the menu at hand, and its list the categories', async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 852 });
  await page.goto('/leeslijst');
  const categories = page.getByRole('button', { name: 'Categorieën tonen' });
  const toMenu = page.getByRole('button', { name: 'Menu tonen' });
  await expect(card(page, 0)).toBeVisible();
  const inList = await toMenu.boundingBox();
  await card(page, 0).click();
  await expect(messagePage(page)).toBeVisible();
  expect(await toMenu.boundingBox()).toEqual(inList);
  await expect(categories).toHaveCount(0);

  await messagePage(page).getByRole('button', { name: 'Nog te lezen', exact: true }).click();
  await categories.click();
  await expect(sheet(page).getByRole('link', { name: /^Nog te lezen/ })).toHaveAttribute('aria-current', 'page');
  await sheet(page).getByRole('link', { name: /^Gelezen/ }).click();
  await expect(page).toHaveURL(/\/leeslijst\/gelezen$/);
  await expect(sheet(page)).toHaveCount(0);
  await expect(page.getByRole('heading', { level: 1, name: 'Gelezen' })).toBeFocused();
});

test('the other messages stand beside the one that is open', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/leeslijst');
  await card(page, 3).getByText(text(3)).click();
  const list = beside(page);
  await expect(list.getByRole('link', { name: /Lezer 3\b/ })).toHaveAttribute('aria-current', 'page');

  await list.getByRole('link', { name: /Lezer 5\b/ }).click();
  await expect(messagePage(page)).toContainText(text(5));
  await expect(list.getByRole('link', { name: /Lezer 5\b/ })).toHaveAttribute('aria-current', 'page');

  // One step back from any of them.
  await page.goBack();
  await expect(messagePage(page)).toHaveCount(0);
  await expect(card(page, 3)).toBeFocused();
});

// Hidden in the one and without room in the other.
for (const width of [1440, 1280]) {
  test(`the keyboard leads from a message to all of its list, ${width} pixels wide`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/leeslijst');
    await card(page, 3).getByText(text(3)).click();
    await expect(beside(page)).toBeVisible();
    if (width === 1440) await page.getByRole('button', { name: 'Categorieën verbergen' }).press('Enter');
    await beside(page).getByRole('button', { name: 'Categorieën tonen' }).press('Enter');
    await page.getByRole('link', { name: /^Nog te lezen/ }).press('Enter');
    await expect(messagePage(page)).toHaveCount(0);
    await expect(card(page, 3)).toBeFocused();
  });
}

test('the list beside a message can be hidden, and stays so for the next one', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/leeslijst');
  await card(page, 3).getByText(text(3)).click();
  await beside(page).getByRole('button', { name: /verbergen$/ }).click();
  await expect(beside(page)).toHaveCount(0);
  await page.keyboard.press('j');
  await expect(messagePage(page)).toContainText(text(2));
  await expect(beside(page)).toHaveCount(0);
  await messagePage(page).getByRole('button', { name: /tonen$/ }).click();
  await expect(beside(page).getByRole('link', { name: /Lezer 2\b/ })).toHaveAttribute('aria-current', 'page');
});

test('Escape closes what is over the message first', async ({ page }) => {
  await page.goto('/leeslijst');
  await card(page, 0).getByText(text(0)).click();
  const opened = messagePage(page);
  await expect(opened).toBeVisible();

  await page.keyboard.press('?');
  const help = page.locator('nldd-window');
  await expect(help).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(help).toHaveCount(0);
  await expect(opened).toBeVisible();

  await page.keyboard.press('Escape');
  await expect(opened).toHaveCount(0);
  await expect(card(page, 0)).toBeFocused();
});

test('r in the list opens a long message at its reply field', async ({ page }) => {
  const long = Array.from({ length: 60 }, (_, i) => `Regel ${i}.`).join('\n\n');
  (await ensureCardContentStub(page)).set(sourceId(COUNT - 1), { message: long, author_display_name: 'Lezer' });
  await page.goto('/leeslijst');
  await mainPage(page).getByRole('article').filter({ hasText: 'Regel 0.' }).focus();
  await page.keyboard.press('r');
  const field = messagePage(page).getByRole('textbox', { name: 'Antwoord' });
  await expect(field).toBeFocused();
  await expect(field).toBeInViewport();
});

test('a message shown in full is so again after one that was opened', async ({ page }) => {
  const stub = await ensureCardContentStub(page);
  const long = `${text(30)}\n\n${'Een regel die de lijst lang maakt.\n\n'.repeat(40)}`;
  stub.set(sourceId(30), { message: long, author_display_name: 'Lezer 30' });
  await page.goto('/leeslijst');
  await card(page, 30).getByRole('button', { name: 'Meer lezen' }).click();
  await card(page, 20).scrollIntoViewIfNeeded();
  const left = await scrollTop(page);

  await card(page, 20).getByText(text(20)).click();
  await expect(messagePage(page)).toBeVisible();
  await page.goBack();
  await expect(card(page, 20)).toBeFocused();
  await expect(card(page, 30).getByRole('button', { name: 'Inklappen' })).toBeAttached();
  await expect.poll(() => scrollTop(page)).toBe(left);
});

// The page stays up while the session is checked.
test('a second key right after the first is not for the message that is left', async ({ page }) => {
  await page.goto('/leeslijst');
  await card(page, 5).getByText(text(5)).click();
  await expect(messagePage(page).getByRole('textbox', { name: 'Antwoord' })).toBeVisible();
  await page.route('**/api/auth/me', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 400));
    await route.continue();
  });
  await page.keyboard.press('v');
  await page.keyboard.press('d');
  await expect(messagePage(page)).toContainText(text(4));
  const read = async () => {
    const resp = await page.request.get(`/api/cards/${await findCardIdBySourceId(page.request, sourceId(5))}`);
    return ((await resp.json()) as { completed_at: string | null }).completed_at;
  };
  expect(await read()).not.toBeNull();
});

test('what was searched for is still there after a message', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/leeslijst');
  await expect(card(page, 0)).toBeVisible();
  await page.keyboard.press('/');
  const field = page.getByRole('searchbox', { name: 'Zoeken in "Nog te lezen"' });
  await field.fill('nummer 7');
  await expect(card(page, 8)).toHaveCount(0);
  await card(page, 7).getByText(text(7)).click();
  await expect(messagePage(page)).toBeVisible();
  await expect(beside(page).getByRole('link')).toHaveCount(1);
  await expect(beside(page)).toContainText('Gezocht op "nummer 7"');

  await page.keyboard.press('Escape');
  await expect(field).toHaveValue('nummer 7');
  await expect(card(page, 8)).toHaveCount(0);
});

test('a link opens a message by itself, with a way to its list', async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 852 });
  const id = await findCardIdBySourceId(page.request, sourceId(4));
  await page.goto(`/leeslijst/nog-te-lezen/${id}`);
  await expect(messagePage(page)).toContainText(text(4));
  await expect(page).toHaveTitle('Bericht - Leeslijst - Waggle');
  await messagePage(page).getByRole('button', { name: 'Nog te lezen', exact: true }).click();
  await expect(card(page, 0)).toBeVisible();

  await page.goto(`/leeslijst/nog-te-lezen/${crypto.randomUUID()}`);
  await expect(page.locator('nldd-inline-dialog').getByText('Dit bericht is niet gevonden.')).toBeVisible();
});
