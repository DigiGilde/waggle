import type { Page } from '@playwright/test';

import type { Card, CardList, ChannelPostsResponse, ThreadMessage } from '../../src/types/api';
import { menu, messagePage, sheet } from './fixtures/page';
import { expect, test } from './fixtures/stack';
import { ensureCardContentStub } from './fixtures/cardContent';
import { findCardIdBySourceId, login } from './fixtures/login';

/**
 * axe-core check on every route, running axe's full default ruleset - WCAG 2.0/2.1
 * A and AA plus its best-practice rules. It started as three named rules
 * (landmark-one-main, region, page-has-heading-one); measured 2026-08-19, the
 * whole set is clean on all routes, so naming three of them only narrowed what
 * the accessibility statement may claim. Experimental rules stay out: axe leaves
 * them out of the default set.
 *
 * This scans each route as it first renders. A route's dialogs, expanded rows and
 * composers are not in scope here - those live in their own specs. The one
 * exception is the open card, scanned in the seeded test below.
 *
 * axe is injected with addInitScript, not addScriptTag: the app's CSP is
 * script-src 'self' and blocks an injected inline <script> (see csp-strict.spec.ts).
 *
 * label-content-name-mismatch (WCAG 2.5.3) is experimental, so it is switched on by hand.
 */

const ROUTES = [
  // '/' is the Postvak now (it used to be the task list, before that moved
  // to its own path below - this list was not updated then, which silently
  // dropped the task list's coverage; fixed here alongside adding Postvak's).
  '/',
  '/meelezen',
  '/zoeken',
  '/kanalen',
  '/kanalen/a1/ch-1',
  '/nog-te-doen',
  '/nog-te-doen/voltooid',
  '/leeslijst',
  '/concept-berichten',
  '/uitgaande-post',
  '/notities',
  '/status',
  '/instellingen',
  '/nieuw-in-waggle',
  '/voorwaarden',
  '/inloggen',
  '/account-verwijderd',
];

// ROUTES scans /notities empty. Done and read cards render dimmed there, and
// that dimming once took their text under 4.5:1, so this scan needs both.
function noteCard(n: number, track: Card['track'], completed: boolean): Card {
  const at = new Date(Date.now() - n * 60_000).toISOString();
  return {
    id: `a11y-note-${n}`,
    account_id: null,
    source: 'mattermost',
    source_id: `a11y-note-${n}`,
    track,
    position: n * 100,
    started_at: null,
    completed_at: completed ? at : null,
    bubble_up_at: null,
    is_bubbled: false,
    viewed_at: null,
    cleanup_status: 'not_applicable',
    cleanup_attempts: 0,
    cleanup_last_error: null,
    cleanup_last_attempt_at: null,
    cleanup_scheduled_at: null,
    source_data: {
      post_id: `a11y-note-post-${n}`,
      channel_id: 'ch1',
      channel_name: 'town-square',
      permalink: `https://example.com/team1/pl/a11y-note-post-${n}`,
      thread_root_id: null,
    },
    notes: `Notitie bij kaart ${n}`,
    created_at: at,
    updated_at: at,
  };
}

async function stubNotedCards(page: Page): Promise<void> {
  const items = [
    noteCard(1, 'reading_list', false),
    noteCard(2, 'reading_list', true),
    noteCard(3, 'todo', true),
  ];
  const body: CardList = { items, total: items.length, has_more: false };
  await page.route('**/api/cards?has_notes=true', (route) => route.fulfill({ json: body }));
  // The stub falls back to the card id when /api/cards does not list it.
  const content = await ensureCardContentStub(page);
  for (const card of items) {
    content.set(card.id, {
      message: 'Zie [het verslag](https://example.com/verslag) voor de details.',
      author_display_name: 'Test User',
      team_name: 'team1',
    });
  }
}

async function stubTargets(page: Page, servers = ['Rijksoverheid']): Promise<void> {
  await page.route('**/api/accounts', (route) => route.fulfill({
    json: {
      accounts: servers.map((label, i) => ({
        id: `a${i + 1}`,
        provider: 'mattermost',
        label,
        base_url: 'https://mm.example.com',
        connected: true,
        status: 'ok',
        status_detail: null,
        username: 'sam',
        last_verified_at: new Date().toISOString(),
      })),
    },
  }));
  // No logo: the team's avatar shows its initials.
  await page.route('**/api/mm/team-image/**', (route) => route.fulfill({ status: 404, json: { error: 'not found' } }));
  const base = { team_id: null, team_display_name: null, avatar_version: 0, last_post_at: 0, last_viewed_at: 0, muted: false };
  await page.route('**/api/mm/targets**', (route) => route.fulfill({
    json: {
      items: [
        { ...base, kind: 'channel', channel_type: 'O', channel_id: 'ch-1', display_name: 'algemeen', team_id: 't1', team_display_name: 'Digitale Overheid' },
        { ...base, kind: 'conversation', channel_type: 'D', channel_id: 'dm-1', display_name: 'Noor Bakker', username: 'noor' },
        { ...base, kind: 'conversation', channel_type: 'G', channel_id: 'gm-1', display_name: 'Noor, Sam' },
      ],
    },
  }));
}

async function stubChannelPosts(page: Page): Promise<void> {
  const message = (n: number, replyCount = 0): ThreadMessage => {
    const at = new Date(Date.now() - n * 60_000).toISOString();
    return {
      post_id: `p${n}`,
      message: 'Zie [het verslag](https://example.com/verslag) voor de details.',
      author_id: 'u1',
      author_username: 'noor',
      author_display_name: 'Noor Bakker',
      author_avatar_version: 0,
      posted_at: at,
      is_root: true,
      is_saved: false,
      root_id: '',
      attachments: [],
      reactions: [],
      reply_count: replyCount,
      last_reply_at: replyCount > 0 ? at : null,
    };
  };
  const body: ChannelPostsResponse = {
    channel: {
      channel_id: 'ch-1',
      channel_type: 'O',
      display_name: 'algemeen',
      participant_ids: [],
      team_id: 't1',
      team_name: 'rijk',
      team_display_name: 'Digitale Overheid',
    },
    messages: [message(30), message(20, 2), message(10)],
    has_earlier: true,
    collapsed_threads: true,
    current_user: { user_id: 'me', username: 'me', display_name: 'Ik', avatar_version: 0, mine: false },
  };
  await page.route('**/api/mm/channels/ch-1/posts?*', (route) => route.fulfill({ json: body }));
}

async function axeViolations(page: Page): Promise<string[]> {
  // Routes are lazy-loaded; scanning too early reports a missing <main> that
  // is merely not rendered yet.
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(300);

  return page.evaluate(async () => {
    const runner = (window as unknown as {
      axe: { run: (ctx: object, opts: object) => Promise<{ violations: { id: string; nodes: { target: unknown[] }[] }[] }> };
    }).axe;
    // nldd-tooltip parks its aria-describedby target as a visually-hidden span on
    // document.body, one per instance, outside every landmark. That is a
    // description belonging to a control inside the page, not content of its own,
    // so excluding it keeps this rule about what the rule is for.
    const result = await runner.run({
      include: ['html'],
      exclude: ['[id^="nldd-tooltip-"]'],
    }, {
      resultTypes: ['violations'],
      rules: { 'label-content-name-mismatch': { enabled: true } },
    });
    return result.violations.map((v) => `${v.id} x${v.nodes.length}`);
  });
}

for (const route of ROUTES) {
  test(`route ${route} is clean on axe-core's full ruleset`, async ({ page }) => {
    await login(page);
    await page.addInitScript({ path: 'node_modules/axe-core/axe.min.js' });

    if (route.startsWith('/kanalen') || route === '/zoeken') await stubTargets(page);
    if (route === '/kanalen/a1/ch-1') await stubChannelPosts(page);

    await page.goto(route);
    if (route === '/zoeken') {
      await expect(page.getByTestId('search-hint')).toBeVisible();
    }
    if (route === '/kanalen') {
      // With a team open, so its rows are checked too.
      await page.getByRole('link', { name: 'Directe berichten' }).click();
      await expect(page.getByRole('link', { name: /Noor Bakker/ })).toBeVisible();
    }
    if (route === '/kanalen/a1/ch-1') {
      await expect(page.locator('li[data-post-id]')).toHaveCount(3);
      await expect(page.getByTestId('thread-footer')).toBeVisible();
    }
    expect(await axeViolations(page)).toEqual([]);
  });
}

// Wide, every route above has its panels beside it. On a phone they come over the page.
test('a page on a phone, with each panel over it, is clean on axe-core\'s full ruleset', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page);
  await page.addInitScript({ path: 'node_modules/axe-core/axe.min.js' });
  await stubTargets(page);
  await page.goto('/kanalen/a1/ch-1');
  const show = page.getByRole('button', { name: 'Kanalen tonen' });
  await expect(show).toBeVisible();
  expect(await axeViolations(page)).toEqual([]);

  await show.click();
  await expect(sheet(page).getByRole('link', { name: /algemeen/ })).toBeVisible();
  expect(await axeViolations(page)).toEqual([]);
  await sheet(page).getByRole('button', { name: 'Teams', exact: true }).click();
  await expect(sheet(page).getByRole('searchbox')).toBeVisible();
  expect(await axeViolations(page)).toEqual([]);
  await sheet(page).getByRole('button', { name: 'Menu', exact: true }).click();
  await expect(menu(page).getByRole('link', { name: 'Leeslijst' })).toBeVisible();
  expect(await axeViolations(page)).toEqual([]);
});

test('the channels of a team on a phone are clean on axe-core\'s full ruleset', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page);
  await page.addInitScript({ path: 'node_modules/axe-core/axe.min.js' });
  await stubTargets(page);
  await page.goto('/kanalen/a1/team/dm');
  await expect(page.getByRole('link', { name: /Noor Bakker/ })).toBeVisible();
  expect(await axeViolations(page)).toEqual([]);
});

test('/kanalen with two servers and an open team is clean on axe-core\'s full ruleset', async ({ page }) => {
  await login(page);
  await page.addInitScript({ path: 'node_modules/axe-core/axe.min.js' });
  await stubTargets(page, ['Rijksoverheid', 'Gemeente']);

  await page.goto('/kanalen');
  await page.getByRole('link', { name: 'Digitale Overheid' }).first().click();
  await expect(page.getByRole('link', { name: /algemeen/ })).toBeVisible();
  expect(await axeViolations(page)).toEqual([]);

  // The panel has room for one tab. NLDD has the others in a menu.
  await page.getByRole('button', { name: 'Meer tabs' }).click();
  await page.getByRole('menuitem', { name: 'Gemeente', exact: true }).click();
  await expect(page.getByRole('tabpanel', { name: 'Gemeente' })).toBeVisible();
  expect(await axeViolations(page)).toEqual([]);
});

test('/kanalen with sections in a team is clean on axe-core\'s full ruleset', async ({ page }) => {
  await login(page);
  await page.addInitScript({ path: 'node_modules/axe-core/axe.min.js' });
  await stubTargets(page);
  const category = { display_name: '', sorting: 'alpha', collapsed: false };
  await page.route('**/api/mm/sidebar?*', (route) => route.fulfill({
    json: {
      team_order: [],
      teams: [{
        team_id: 't1',
        categories: [{ ...category, id: 'fav', kind: 'favorites', channel_ids: ['dm-1'] }],
      }],
    },
  }));

  await page.goto('/kanalen/a1/team/dm');
  await expect(page.getByRole('button', { name: 'Overige gesprekken' })).toBeVisible();
  await expect(page.getByRole('link', { name: /Noor Bakker/ })).toBeVisible();
  expect(await axeViolations(page)).toEqual([]);
});

test('/notities with done and read cards is clean on axe-core\'s full ruleset', async ({ page }) => {
  await login(page);
  await page.addInitScript({ path: 'node_modules/axe-core/axe.min.js' });
  await stubNotedCards(page);

  await page.goto('/notities');
  await expect(page.getByText('Zie het verslag voor de details.')).toHaveCount(3);

  // The grey alone would say "done" by colour only (WCAG 1.4.1).
  const cards = page.getByRole('article');
  await expect(cards.nth(1).getByText('Gelezen', { exact: true })).toBeVisible();
  await expect(cards.nth(2).getByText('Voltooid', { exact: true })).toBeVisible();
  await expect(page.locator('nldd-tag')).toHaveCount(2);

  expect(await axeViolations(page)).toEqual([]);
});

// The route scan runs on an empty account; this seeds what it never meets.
test('cards, Postvak rows and queued posts are clean on axe-core', async ({ page }) => {
  await login(page);
  const request = page.context().request;
  const sourceId = `e2e-a11y-${process.pid}-${Date.now()}`;
  const past = new Date(Date.now() - 60_000).toISOString();
  const imported = await request.post('/api/me/import', {
    data: {
      mode: 'merge',
      bundle: {
        format_version: 1,
        exported_at: new Date().toISOString(),
        encrypted: false,
        data: {
          cards: [{
            id: crypto.randomUUID(),
            source: 'mattermost',
            source_id: sourceId,
            track: 'todo',
            started_at: past,
            completed_at: null,
            position: 100,
            bubble_up_at: null,
            viewed_at: null,
            source_data: {
              post_id: `e2e-post-${sourceId}`,
              channel_id: 'ch1',
              channel_name: 'town-square',
              permalink: 'https://mm.example.com/team1/pl/post1',
              thread_root_id: null,
            },
            notes: '',
            created_at: past,
            updated_at: past,
          }],
          settings: { sync_interval_seconds: 300, theme: 'system', open_links_in_desktop_app: false },
          outgoing_posts: [],
        },
      },
    },
  });
  expect(imported.ok()).toBe(true);
  const stub = await ensureCardContentStub(page);
  stub.set(sourceId, {
    message: 'Zie [het verslag](https://example.com/verslag) voor de details.',
    author_display_name: 'Noor Bakker',
    channel_display_name: 'Town Square',
    team_name: 'team1',
  });
  const cardId = await findCardIdBySourceId(request, sourceId);
  const scheduled = await request.post(`/api/cards/${cardId}/scheduled-posts`, {
    data: {
      content: 'Komt goed.',
      scheduled_at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
      abort_on_thread_change: false,
      mark_card_done_on_send: false,
      file_refs: [],
      sequence: 0,
    },
  });
  expect(scheduled.ok()).toBe(true);

  await page.route('**/api/accounts', (route) => route.fulfill({
    json: {
      accounts: [{
        id: 'a1',
        provider: 'mattermost',
        label: 'Rijksoverheid',
        base_url: 'https://mm.example.com',
        connected: true,
        status: 'ok',
        status_detail: null,
        username: 'sam',
        last_verified_at: new Date().toISOString(),
      }],
    },
  }));
  const unreadRow = {
    channel_type: 'O',
    team_id: 't1',
    team_name: 'rijk',
    team_display_name: 'Digitale Overheid',
    muted: false,
    threads: [],
    priority: 'top',
    priority_source: 'default',
    participant_ids: [],
    last_activity_at: 1000,
  };
  await page.route('**/api/mm/unread?*', (route) => route.fulfill({
    json: {
      items: [
        { ...unreadRow, channel_id: 'ch-1', display_name: 'algemeen', unread_count: 12, mention_count: 2 },
        {
          ...unreadRow,
          channel_id: 'dm-1',
          channel_type: 'D',
          display_name: 'Noor Bakker',
          team_display_name: '',
          participant_ids: ['u1'],
          unread_count: 3,
          mention_count: 1,
        },
      ],
    },
  }));
  await page.addInitScript({ path: 'node_modules/axe-core/axe.min.js' });

  await page.goto('/');
  await expect(page.getByRole('button', { name: /^algemeen, Digitale Overheid/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Noor Bakker/ })).toBeVisible();
  expect(await axeViolations(page), 'route /').toEqual([]);

  await page.goto('/nog-te-doen');
  const card = page.locator(`nldd-card[data-card-id="${cardId}"]`);
  await expect(card.getByRole('link', { name: 'het verslag' })).toBeVisible();
  await expect(card).toHaveRole('article');
  await expect(card).toHaveAccessibleDescription('');
  await expect(page.getByRole('region', { name: 'Doe nu' }))
    .toHaveAccessibleDescription('Enter opent een kaart');
  expect(await axeViolations(page), 'route /nog-te-doen').toEqual([]);

  await card.click();
  const opened = messagePage(page);
  const status = opened.getByRole('group', { name: 'Status' });
  const current = status.getByRole('button', { pressed: true });
  await expect(current).toHaveAccessibleName('Doe nu D');
  await current.focus();
  await expect(current).toBeFocused();
  await expect(status.getByRole('button', { pressed: true })).toHaveCount(1);
  const notes = opened.getByRole('button', { name: 'Toon mijn notities' });
  await expect(notes).toBeVisible();
  await expect(notes).not.toHaveAttribute('aria-pressed', /.*/);
  expect(await axeViolations(page), 'an open message on /nog-te-doen').toEqual([]);
  await page.keyboard.press('Escape');

  await page.goto('/uitgaande-post');
  const outboxLink = page.getByRole('link', { name: 'het verslag' });
  await expect(outboxLink).toBeVisible();
  // A trial click fails when the card's overlay button covers the link.
  await outboxLink.click({ trial: true });
  expect(await axeViolations(page), 'route /uitgaande-post').toEqual([]);
});
