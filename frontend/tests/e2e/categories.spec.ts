import type { Page } from '@playwright/test';

import { ensureCardContentStub } from './fixtures/cardContent';
import { login } from './fixtures/login';
import { bottomBar, mainPage, menu, panel, sheet } from './fixtures/page';
import { expect, test } from './fixtures/stack';

const title = (page: Page, name: string) => page.getByRole('heading', { level: 1, name });
const category = (page: Page, name: string) =>
  panel(page, 'Categorieën').getByRole('link', { name });
const hide = (page: Page) => page.getByRole('button', { name: 'Categorieën verbergen' });
const show = (page: Page) => page.getByRole('button', { name: 'Categorieën tonen' });

const HOUR_AGO = new Date(Date.now() - 3_600_000).toISOString();
const CARDS = [
  { name: 'nu', text: 'Bel de leverancier', started_at: HOUR_AGO, completed_at: null },
  { name: 'later', text: 'Ruim de map op', started_at: null, completed_at: null },
  { name: 'klaar', text: 'Verslag gestuurd', started_at: null, completed_at: HOUR_AGO },
];

/** One card in Doe nu, Backlog and Voltooid each. */
async function seed(page: Page): Promise<void> {
  const id = (name: string) => `e2e-category-${name}-${process.pid}`;
  const resp = await page.context().request.post('/api/me/import', {
    data: {
      mode: 'replace',
      bundle: {
        format_version: 1,
        exported_at: HOUR_AGO,
        encrypted: false,
        data: {
          cards: CARDS.map(({ name, started_at, completed_at }, i) => ({
            id: crypto.randomUUID(),
            source: 'mattermost',
            source_id: id(name),
            track: 'todo',
            started_at,
            completed_at,
            position: (i + 1) * 100,
            bubble_up_at: null,
            viewed_at: HOUR_AGO,
            source_data: {
              post_id: id(name),
              channel_id: 'ch1',
              channel_name: 'tc',
              permalink: 'https://example.com/t/pl/p',
              thread_root_id: null,
            },
            notes: '',
            created_at: HOUR_AGO,
            updated_at: HOUR_AGO,
          })),
          settings: { sync_interval_seconds: 300, theme: 'system', open_links_in_desktop_app: false },
        },
      },
    },
  });
  expect(resp.ok(), await resp.text()).toBe(true);
  const stub = await ensureCardContentStub(page);
  for (const { name, text } of CARDS) {
    stub.set(id(name), {
      message: text,
      author_display_name: 'Noor Bakker',
      channel_display_name: 'tc',
      team_name: 't',
    });
  }
}

test.beforeEach(async ({ page }) => {
  await login(page);
  await seed(page);
});

test('a category shows its own cards, and back leads to all of them', async ({ page }) => {
  await page.goto('/nog-te-doen');
  await expect(category(page, 'Alles')).toHaveAttribute('aria-current', 'page');
  await expect(category(page, 'Doe nu 1')).toBeVisible();
  await expect(category(page, 'Nieuw 0')).toBeVisible();

  await category(page, 'Backlog 1').click();
  await expect(page).toHaveURL(/\/nog-te-doen\/backlog$/);
  await expect(page).toHaveTitle('Backlog - Nog te doen - Waggle');
  await expect(title(page, 'Backlog')).toBeFocused();
  await expect(category(page, 'Backlog 1')).toHaveAttribute('aria-current', 'page');
  // Folded with the others, open on its own.
  await expect(mainPage(page).getByText('Ruim de map op')).toBeVisible();
  await expect(mainPage(page).getByText('Bel de leverancier')).toHaveCount(0);
  await expect(mainPage(page).locator('button[aria-expanded][aria-controls^="section-body"]')).toHaveCount(0);

  await page.goBack();
  await expect(title(page, 'Nog te doen')).toBeFocused();
  await expect(page).toHaveTitle('Nog te doen - Waggle');
  await expect(mainPage(page).getByText('Bel de leverancier')).toBeVisible();
});

test('a card that is done leaves its category, and the numbers follow', async ({ page }) => {
  await page.goto('/nog-te-doen/doe-nu');
  await expect(category(page, 'Doe nu 1')).toBeVisible();
  await expect(category(page, 'Voltooid 1')).toBeVisible();
  await mainPage(page).getByRole('button', { name: 'Voltooi V', exact: true }).click();
  await expect(category(page, 'Doe nu 0')).toBeVisible();
  await expect(category(page, 'Voltooid 2')).toBeVisible();
  await expect(mainPage(page).getByText('Bel de leverancier')).toHaveCount(0);
});

test('back leaves an open card together with its category', async ({ page }) => {
  await page.goto('/nog-te-doen');
  await category(page, 'Backlog 1').click();
  await mainPage(page).getByText('Ruim de map op').click();
  await expect(page.locator('nldd-window')).toBeVisible();
  await page.goBack();
  await expect(page.locator('nldd-window')).toHaveCount(0);
  await expect(title(page, 'Nog te doen')).toBeFocused();
});

test('the search looks in the category only', async ({ page }) => {
  await page.goto('/nog-te-doen/doe-nu');
  await expect(mainPage(page).getByText('Bel de leverancier')).toBeVisible();
  await page.keyboard.press('/');
  const field = page.getByRole('searchbox', { name: 'Zoeken in "Doe nu"' });
  await expect(field).toBeFocused();
  await field.fill('leverancier');
  await expect(mainPage(page).getByText('Bel de leverancier')).toBeVisible();
  await field.fill('map');
  await expect(mainPage(page).getByText('Geen items gevonden voor deze zoekterm.')).toBeVisible();

  // Among all of them it goes on, in the one that was folded.
  await category(page, 'Alles').click();
  await expect(mainPage(page).getByText('Ruim de map op')).toBeVisible();
});

test('the panel can be hidden by itself, on both pages, and that is remembered', async ({ page }) => {
  await page.goto('/nog-te-doen');
  await hide(page).click();
  await expect(panel(page, 'Categorieën')).toHaveCount(0);
  await expect(show(page)).toBeFocused();
  await expect(menu(page).getByRole('link', { name: 'Nog te doen' })).toBeVisible();

  await page.goto('/leeslijst');
  await expect(title(page, 'Leeslijst')).toBeVisible();
  await expect(panel(page, 'Categorieën')).toHaveCount(0);

  await show(page).click();
  await expect(category(page, 'Nog te lezen')).toBeVisible();
  await expect(hide(page)).toBeFocused();
});

test('on a phone the bar brings the panel over the page', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/nog-te-doen/voltooid');
  await expect(title(page, 'Voltooid')).toBeVisible();
  await expect(mainPage(page).getByText('Verslag gestuurd')).toBeVisible();
  await expect(panel(page, 'Categorieën')).toHaveCount(0);
  await expect(show(page)).toHaveCount(0);

  await bottomBar(page).getByRole('link', { name: 'Nog te doen' }).click();
  await expect(sheet(page).getByRole('link', { name: 'Voltooid 1' })).toHaveAttribute('aria-current', 'page');
  await sheet(page).getByRole('link', { name: 'Backlog 1' }).click();
  await expect(page).toHaveURL(/\/nog-te-doen\/backlog$/);
  await expect(sheet(page)).toHaveCount(0);
  await expect(title(page, 'Backlog')).toBeFocused();

  // It has no item in the bar.
  await page.goto('/leeslijst');
  await show(page).click();
  await expect(sheet(page).getByRole('link', { name: /^Nog te lezen/ })).toBeVisible();
});

test('the panel makes way where the cards would get too narrow', async ({ page }) => {
  await page.goto('/nog-te-doen');
  await page.setViewportSize({ width: 1219, height: 800 });
  await expect(category(page, 'Alles')).toBeVisible();
  expect((await mainPage(page).boundingBox())!.width).toBeGreaterThanOrEqual(720);
  await page.setViewportSize({ width: 1218, height: 800 });
  await expect(panel(page, 'Categorieën')).toHaveCount(0);
  await expect(menu(page).getByRole('link', { name: 'Nog te doen' })).toBeVisible();

  await show(page).click();
  await sheet(page).getByRole('link', { name: 'Backlog 1' }).click();
  await expect(title(page, 'Backlog')).toBeFocused();
  await expect(sheet(page)).toHaveCount(0);
});

test('an unknown category shows all of them', async ({ page }) => {
  await page.goto('/nog-te-doen/bestaat-niet');
  await expect(title(page, 'Nog te doen')).toBeVisible();
  await expect(category(page, 'Alles')).toHaveAttribute('aria-current', 'page');
});
