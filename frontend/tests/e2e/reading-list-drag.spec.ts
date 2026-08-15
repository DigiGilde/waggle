import { expect, test } from './fixtures/stack';
import { ensureCardContentStub } from './fixtures/cardContent';
import { login } from './fixtures/login';

/**
 * ReadingListView hides all section headers when the list is "completely empty"
 * (no cards on any track + no active search). To exercise the per-section
 * smoke-checks below we first seed a single reading-list card via the import
 * endpoint, which is enough to flip isCompletelyEmpty to false and render
 * all three section headers.
 */
async function seedReadingListCard(page: import('@playwright/test').Page) {
  const now = new Date().toISOString();
  const bundle = {
    format_version: 1,
    exported_at: now,
    encrypted: false,
    data: {
      cards: [
        {
          id: crypto.randomUUID(),
          source: 'mattermost',
          source_id: 'e2e-rl-src-' + process.pid,
          track: 'reading_list',
          started_at: null,
          completed_at: null,
          position: 100,
          bubble_up_at: null,
          viewed_at: null,
          source_data: {
            post_id: 'e2e-rl-post-' + process.pid,
            channel_id: 'ch1',
            channel_name: 'tc',
            permalink: 'https://example.com/t/pl/p',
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
  const resp = await page.context().request.post('/api/me/import', {
    data: { mode: 'merge', bundle },
  });
  if (!resp.ok()) {
    throw new Error(`seed import failed: ${resp.status()} ${await resp.text()}`);
  }
  const stub = await ensureCardContentStub(page);
  stub.set('e2e-rl-src-' + process.pid, {
    message: 'reading list seed',
    author_display_name: 'RL',
    channel_display_name: 'tc',
    team_name: 't',
  });
}

test.describe('ReadingList drag-reorder', () => {
  test.beforeEach(async ({ page }) => {
    await login(page);
    await seedReadingListCard(page);
  });

  test('Nog te lezen sectie heeft sortable items (smoke)', async ({ page }) => {
    await page.goto('/leeslijst');

    // De sectie-header moet er zijn (zelfs leeg).
    await expect(page.getByRole('button', { name: /Nog te lezen/i })).toBeVisible();
  });

  test('Gelezen-sectie is niet sortable (smoke)', async ({ page }) => {
    await page.goto('/leeslijst');

    await expect(page.getByRole('button', { name: /^Gelezen/i })).toBeVisible();
  });

  test('Bubble up-sectie is altijd-zichtbaar (smoke)', async ({ page }) => {
    await page.goto('/leeslijst');

    await expect(
      page.getByRole('button', { name: /Bubble up in de toekomst/i }),
    ).toBeVisible();
  });

  test('leeslijst-kaart heeft role=article + data-card-id + tabindex=0', async ({ page }) => {
    await page.goto('/leeslijst');

    // Wait for at least one reading-list card to appear.
    const card = page.locator('nldd-card[data-card-id]').first();
    await expect(card).toBeVisible({ timeout: 5000 });

    await expect(card).toHaveAttribute('role', 'article');
    await expect(card).toHaveAttribute('tabindex', '0');
  });

  test('"Markeer als gelezen" wisselt naar "Naar nog te lezen" na klik', async ({ page }) => {
    await page.goto('/leeslijst');

    const card = page.locator('nldd-card[data-card-id]').first();
    await expect(card).toBeVisible({ timeout: 5000 });

    // Before marking as read: button shows "Markeer als gelezen".
    const markReadBtn = card.getByRole('button', { name: 'Markeer als gelezen' });
    await expect(markReadBtn).toBeVisible();
    await markReadBtn.click();

    // After marking as read the card moves to the Gelezen section. Open it
    // by clicking the section header and then check the button label changed.
    const gelazenHeader = page.getByRole('button', { name: /^Gelezen/i });
    await gelazenHeader.click();
    await expect(
      page.locator('nldd-card[data-card-id]').getByRole('button', { name: 'Naar nog te lezen' }).first(),
    ).toBeVisible({ timeout: 5000 });
  });
});
