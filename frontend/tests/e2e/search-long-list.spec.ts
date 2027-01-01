import type { Page } from '@playwright/test';

import { expect, test } from './fixtures/stack';
import { ensureCardContentStub } from './fixtures/cardContent';
import { login } from './fixtures/login';

const TOTAL = 300;
const MATCH_EVERY = 10;
const MATCHES = TOTAL / MATCH_EVERY;
const TERM = 'zoekwoord';
// Generous on purpose: a contended runner must not flake it, while a full
// remount of the list (3.8 s locally for 300 cards) still fails it.
const MAX_TASK_MS = 1000;
// Waiting is not what this test measures; MAX_TASK_MS is.
const WAIT = { timeout: 60_000 };

type Marked = { __e2eMark?: boolean };

async function seedLongReadingList(page: Page) {
  const now = new Date().toISOString();
  const run = `${process.pid}-${Date.now()}`;
  const sourceId = (i: number) => `e2e-long-src-${run}-${i}`;
  const bundle = {
    format_version: 1,
    exported_at: now,
    encrypted: false,
    data: {
      cards: Array.from({ length: TOTAL }, (_, i) => ({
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
          post_id: `e2e-long-post-${run}-${i}`,
          channel_id: 'ch1',
          channel_name: 'tc',
          permalink: 'https://example.com/t/pl/p',
          thread_root_id: null,
        },
        notes: '',
        created_at: now,
        updated_at: now,
      })),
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
  for (let i = 0; i < TOTAL; i++) {
    stub.set(sourceId(i), {
      message: i % MATCH_EVERY === 0 ? `Bericht ${i} met ${TERM}` : `Bericht ${i} gewoon`,
      author_display_name: 'RL',
      channel_display_name: 'tc',
      team_name: 't',
    });
  }
}

// The <li> in SortableSection is keyed by card id, so it is the node a remount replaces.
const ROWS = 'li[data-card-id]';

async function rowStats(page: Page) {
  return page.evaluate((sel) => {
    const visible = [...document.querySelectorAll<HTMLElement>(sel)].filter((el) =>
      el.checkVisibility({ visibilityProperty: true }),
    );
    return {
      visible: visible.length,
      visibleUntagged: visible.filter((el) => !(el as unknown as Marked).__e2eMark).length,
    };
  }, ROWS);
}

test.describe('Search in a long reading list', () => {
  test('typing and clearing keeps every row mounted', async ({ page }) => {
    test.slow();
    await login(page);
    await seedLongReadingList(page);
    await page.goto('/leeslijst');

    // The worker's database may already hold reading-list cards from other specs.
    await expect.poll(() => page.locator(ROWS).count(), WAIT).toBeGreaterThanOrEqual(TOTAL);
    const rows = await page.locator(ROWS).count();
    await page.evaluate((sel) => {
      for (const el of document.querySelectorAll(sel)) (el as unknown as Marked).__e2eMark = true;
    }, ROWS);

    await page.keyboard.press('/');
    const search = page.getByRole('searchbox', { name: 'Zoeken in "Nog te lezen"' });
    await expect(search).toBeFocused(WAIT);

    await page.evaluate(() => {
      const w = window as unknown as { __longTasks: number[] };
      w.__longTasks = [];
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) w.__longTasks.push(e.duration);
      }).observe({ type: 'longtask' });
    });

    await search.fill(TERM);
    await expect.poll(async () => (await rowStats(page)).visible, WAIT).toBe(MATCHES);
    expect((await rowStats(page)).visibleUntagged, 'matching rows were remounted').toBe(0);

    await search.fill('');
    await expect.poll(async () => (await rowStats(page)).visible, WAIT).toBe(rows);
    expect((await rowStats(page)).visibleUntagged, 'rows were remounted after clearing').toBe(0);

    const tasks = await page.evaluate(
      () => (window as unknown as { __longTasks: number[] }).__longTasks,
    );
    const max = Math.round(Math.max(0, ...tasks));
    console.log(`search long list: ${tasks.length} long tasks, max ${max} ms`);
    test.info().annotations.push({
      type: 'longtask-max-ms',
      description: `${max} (${tasks.length} tasks)`,
    });
    expect(max, 'longest main-thread task while typing and clearing').toBeLessThan(MAX_TASK_MS);
  });
});
