/**
 * What SafeMarkdown puts in the DOM, checked in a real browser: the unit tests
 * run in happy-dom, where DOMPurify's attribute filtering does not hold, so the
 * XSS half can only be proven here. A Mattermost message is attacker-controlled
 * text, and so is a display name that comes back from mention resolution.
 */
import { expect, test } from './fixtures/stack';
import { stubCardContent } from './fixtures/cardContent';
import { login } from './fixtures/login';

const PAYLOAD = [
  'begin',
  '<img src="x" onerror="window.__xss = \'img\'">',
  '<script>window.__xss = "script"</script>',
  '<svg><script>window.__xss = "svg"</script></svg>',
  '<iframe src="javascript:window.__xss = \'iframe\'"></iframe>',
  '<div style="position:fixed;inset:0" onclick="window.__xss = \'div\'">overlay</div>',
  '[markdown-link](javascript:window.__xss=\'md\')',
  '<a href="javascript:window.__xss=\'a\'">html-link</a>',
  '<form action="https://evil.example"><input name="x"></form>',
  'cc @mallory',
  '- [x] taak af',
  'einde',
].join('\n\n');

test('a hostile message renders as inert text and markup', async ({ page }) => {
  const now = new Date().toISOString();
  const card = {
    id: 'e2e-xss-card-' + process.pid,
    account_id: 'a1',
    source: 'mattermost',
    source_id: 'e2e-xss-src-' + process.pid,
    track: 'reading_list',
    position: 100,
    started_at: null,
    completed_at: null,
    bubble_up_at: null,
    is_bubbled: false,
    viewed_at: null,
    cleanup_status: 'not_applicable',
    cleanup_attempts: 0,
    cleanup_last_error: null,
    cleanup_last_attempt_at: null,
    cleanup_scheduled_at: null,
    source_data: {
      post_id: 'e2e-xss-post-' + process.pid,
      channel_id: 'ch1',
      channel_name: 'town-square',
      permalink: 'https://example.com/team1/pl/post-xss',
      thread_root_id: null,
    },
    notes: '',
    created_at: now,
    updated_at: now,
  };
  await page.route('**/api/accounts', (route) =>
    route.fulfill({
      json: {
        accounts: [
          {
            id: 'a1',
            provider: 'mattermost',
            label: 'Rijksoverheid',
            base_url: 'https://example.com',
            connected: true,
            status: 'ok',
            status_detail: null,
            username: 'sam',
            last_verified_at: now,
          },
        ],
      },
    }),
  );
  await page.route('**/api/cards/reading-list', (route) =>
    route.fulfill({ json: { items: [card], total: 1, has_more: false } }),
  );
  await stubCardContent(page, {
    [card.id]: {
      message: PAYLOAD,
      author_display_name: 'Sam Bakker',
      channel_display_name: 'town-square',
      team_name: 'team1',
    },
  });
  // The display name is attacker-controlled too: anyone can set their own.
  await page.route(/\/api\/mm\/(cards\/[^/]+\/)?resolve-mentions$/, (route) =>
    route.fulfill({
      json: {
        users: {
          mallory: {
            user_id: 'mm-mallory',
            username: 'mallory',
            display_name: '<img src=x onerror="window.__xss=\'name\'">',
            avatar_version: 0,
            position: '',
          },
        },
      },
    }),
  );
  await page.route('**/api/mm/avatar/**', (route) => route.fulfill({ status: 404 }));

  await login(page);
  await page.goto('/leeslijst');
  const body = page.locator(`nldd-card[data-card-id="${card.id}"] .wg-prose`).first();
  await expect(body).toContainText('einde');
  // The mention has resolved, so the name went through the pipeline too.
  const mention = body.locator('button.mm-mention[data-mm-user="mallory"]');
  await expect(mention).toContainText('<img src=x');

  // Give an onerror on a broken image every chance to fire.
  await page.waitForTimeout(500);

  expect(await body.locator('script, iframe, form, svg, [style], [onclick], [onerror]').count()).toBe(0);
  // A broken <img> keeps nothing it could load or run; only the emoji proxy may set a src.
  const srcs = await body.locator('img').evaluateAll((imgs) => imgs.map((i) => i.getAttribute('src')));
  expect(srcs.filter((src) => src !== null && !src.startsWith('/api/mm/emoji/'))).toEqual([]);
  // The task-list checkbox is the one input that stays, and it cannot be ticked.
  const inputs = await body.locator('input').evaluateAll((els) =>
    els.map((i) => `${i.getAttribute('type')}:${i.hasAttribute('disabled')}`),
  );
  expect(inputs).toEqual(['checkbox:true']);
  const hrefs = await body.locator('a').evaluateAll((as) => as.map((a) => a.getAttribute('href')));
  expect(hrefs.filter((h) => h && /^\s*javascript:/i.test(h))).toEqual([]);

  // A javascript: link that did survive as text must not run when clicked.
  for (const text of ['markdown-link', 'html-link']) {
    const link = body.getByText(text).first();
    if (await link.count()) await link.click({ force: true });
  }
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => (window as unknown as { __xss?: string }).__xss)).toBeUndefined();
});
