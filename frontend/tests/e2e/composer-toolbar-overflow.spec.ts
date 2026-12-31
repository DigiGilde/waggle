/**
 * The composer toolbar collapses whole groups into the "Meer" menu rather than
 * wrapping a stray button onto a second row. Needs real layout (container
 * queries + flex wrapping), so it cannot live in vitest.
 *
 * The Postvak's inline composer is the tight case: its toolbar slot measures
 * 600px on a desktop viewport, and the full button set needs 610px.
 */
import type { Page } from '@playwright/test';

import { login } from './fixtures/login';
import { expect, test } from './fixtures/stack';

function account() {
  return {
    id: 'a1',
    provider: 'mattermost',
    label: 'Rijksoverheid',
    base_url: 'https://mm.example.com',
    connected: true,
    status: 'ok',
    status_detail: null,
    username: 'sam',
    last_verified_at: new Date().toISOString(),
  };
}

function row() {
  return {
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
  };
}

/** Rows the toolbar's buttons occupy. `display: contents` groups are flattened. */
async function toolbarRows(page: Page): Promise<number> {
  return page.evaluate(() => {
    const toolbar = document.querySelector('.composer-toolbar-slot [role="toolbar"]')!;
    const leaves: Element[] = [];
    const walk = (el: Element) => {
      for (const c of Array.from(el.children)) {
        const display = getComputedStyle(c).display;
        if (display === 'none') continue;
        if (display === 'contents') walk(c);
        else leaves.push(c);
      }
    };
    walk(toolbar);
    return new Set(leaves.map((e) => Math.round(e.getBoundingClientRect().top))).size;
  });
}

/** 1 when the footer's own children (toolbar, send button) share one line. */
async function footerRows(page: Page): Promise<number> {
  return page.evaluate(() => {
    const footer = document.querySelector('.composer-footer')!;
    const centres = Array.from(footer.children)
      .map((c) => c.getBoundingClientRect())
      .filter((r) => r.height > 0)
      .map((r) => (r.top + r.bottom) / 2);
    return Math.max(...centres) - Math.min(...centres) < 12 ? 1 : 2;
  });
}

async function openInlineComposer(page: Page): Promise<void> {
  await page.route('**/api/accounts', (route) => route.fulfill({ json: { accounts: [account()] } }));
  await page.route('**/api/mm/unread?*', (route) =>
    route.fulfill({ json: { items: [row()] } }),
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

  await login(page);
  await page.goto('/');
  await page.getByRole('button', { name: /^algemeen,/ }).click();
  await expect(page.getByText('hallo daar')).toBeVisible();

  const bar = page.locator('li[data-post-id="p1"] .wg-message-actions');
  await page.locator('li[data-post-id="p1"]').hover();
  await expect.poll(() => bar.evaluate((el) => getComputedStyle(el).opacity)).toBe('1');
  await bar.getByTestId('message-action-reply').click();
  await expect(page.locator('.composer-toolbar-slot')).toBeVisible();
}

test('the inline composer toolbar stays on one row at every width', async ({ page }) => {
  await openInlineComposer(page);

  // A phone keeps one row too: Paragraaf and Meer, next to the send button.
  // Only at 320px does the send button take a line of its own.
  for (const width of [1600, 1280, 1100, 1000, 900, 800, 700, 600, 500, 390, 360, 320]) {
    await page.setViewportSize({ width, height: 900 });
    await expect.poll(() => toolbarRows(page), { timeout: 5_000 }).toBe(1);
    if (width >= 360) await expect.poll(() => footerRows(page), { timeout: 5_000 }).toBe(1);
  }
});

// The send button grows from "Verzend" to "Verzend in kanaal" while you look at
// the toolbar, so one step must not take a whole row of buttons with it.
test('the toolbar gives up a few buttons at a time as it narrows', async ({ page }) => {
  await openInlineComposer(page);
  const visibleButtons = () =>
    page
      .locator('.composer-toolbar-slot nldd-icon-button')
      .evaluateAll((els) => els.filter((el) => (el as HTMLElement).offsetWidth > 0).length);

  await page.setViewportSize({ width: 1280, height: 900 });
  let previous = await visibleButtons();
  for (let width = 1000; width >= 360; width -= 10) {
    await page.setViewportSize({ width, height: 900 });
    const count = await visibleButtons();
    expect(previous - count, `buttons lost at ${width}px`).toBeLessThanOrEqual(3);
    expect(await toolbarRows(page), `rows at ${width}px`).toBe(1);
    previous = count;
  }
  expect(previous).toBe(1);
});
