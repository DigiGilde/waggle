import { expect, test } from './fixtures/stack';
import { ensureCardContentStub } from './fixtures/cardContent';
import { login } from './fixtures/login';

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

  test('leeslijst-kaart heeft role=article + data-card-id + tabindex=0', async ({ page }) => {
    await page.goto('/leeslijst');

    // Wait for at least one reading-list card to appear.
    const card = page.locator('nldd-card[data-card-id]').first();
    await expect(card).toBeVisible({ timeout: 5000 });

    await expect(card).toHaveAttribute('role', 'article');
    await expect(card).toHaveAttribute('tabindex', '0');
  });

  test('on a phone a card is a row: its text starts at the margin of the page', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/leeslijst');
    const card = page.locator('nldd-card[data-card-id]').filter({ hasText: 'reading list seed' });
    await expect(card).toBeVisible();
    const text = (await card.locator('.wg-prose').boundingBox())!;
    expect(text.x).toBeCloseTo(16, 0);
    expect(text.width).toBeCloseTo(358, 0);
    // No attribute for this: CardShell sets a private variable of nldd-card.
    const frame = await card.evaluate((el) =>
      getComputedStyle(el.shadowRoot!.querySelector('.card')!, '::after').outlineWidth);
    expect(frame).toBe('0px');

    const centre = async (l: import('@playwright/test').Locator) => {
      const b = (await l.boundingBox())!;
      return b.y + b.height / 2;
    };
    const more = await centre(card.getByRole('button', { name: 'Toon volledig bron-pad' }));
    const channel = await centre(card.getByTitle('tc'));
    expect(Math.abs(more - channel)).toBeLessThan(2.5);
  });

  test('"Markeer als gelezen" wisselt naar "Naar nog te lezen" na klik', async ({ page }) => {
    await page.goto('/leeslijst');

    const card = page.locator('nldd-card[data-card-id]').filter({ hasText: 'reading list seed' });
    await expect(card).toBeVisible({ timeout: 5000 });

    // Before marking as read: button shows "Markeer als gelezen".
    const markReadBtn = card.getByRole('button', { name: 'Markeer als gelezen' });
    await expect(markReadBtn).toBeVisible();
    await markReadBtn.click();

    // It goes to "Gelezen", where the button leads back.
    await expect(card).toHaveCount(0);
    await page.goto('/leeslijst/gelezen');
    await expect(
      page.locator('nldd-card[data-card-id]').getByRole('button', { name: 'Naar nog te lezen' }).first(),
    ).toBeVisible({ timeout: 5000 });
  });
});
