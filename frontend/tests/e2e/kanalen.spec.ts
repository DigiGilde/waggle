/**
 * E2E for the channel overview (`/kanalen`). Mattermost is stubbed at the network
 * boundary, same convention as postvak.spec.ts.
 */
import type { Locator, Page } from '@playwright/test';

import type { Sidebar, SidebarCategory } from '../../src/types/api';
import { login } from './fixtures/login';
import {
  mainPage,
  menu,
  panel,
  scrollMax,
  scrollPageToEnd,
  scrollTop,
  sheet,
} from './fixtures/page';
import { expect, test } from './fixtures/stack';

const target = {
  kind: 'channel',
  channel_type: 'O',
  team_id: 't1',
  team_display_name: 'Digitale Overheid',
  username: null,
  mm_user_id: null,
  avatar_version: 0,
  last_post_at: 0,
  last_viewed_at: 0,
  muted: false,
};

function account(id: string, label: string) {
  return {
    id,
    provider: 'mattermost',
    label,
    base_url: `https://${id}.example.com`,
    connected: true,
    status: 'ok',
    status_detail: null,
    username: 'sam',
    last_verified_at: new Date().toISOString(),
  };
}

async function stubMattermost(page: Page): Promise<void> {
  await page.route('**/api/accounts', (route) => route.fulfill({
    json: { accounts: [account('a1', 'Rijksoverheid')] },
  }));
  await page.route('**/api/mm/unread?*', (route) => route.fulfill({ json: { items: [] } }));
  await page.route('**/api/mm/sidebar?*', (route) => route.fulfill({ json: { team_order: [], teams: [] } }));
  await page.route('**/api/mm/targets**', (route) => route.fulfill({
    json: {
      items: [
        { ...target, channel_id: 'ch-1', display_name: 'algemeen', last_viewed_at: 30 },
        {
          ...target,
          channel_id: 'dm-1',
          kind: 'conversation',
          channel_type: 'D',
          display_name: 'Noor Bakker',
          username: 'noor',
          team_id: null,
          team_display_name: null,
          last_viewed_at: 20,
        },
        {
          ...target,
          channel_id: 'ch-2',
          display_name: 'Interbestuurlijke-samenwerkingsovereenkomsten-en-verantwoordingsrapportages',
          team_id: 't2',
          team_display_name: 'Ministerie van Binnenlandse Zaken en Koninkrijksrelaties',
        },
      ],
    },
  }));
}

/** The rows of a list with links, wherever that is on the screen. */
function rowsOf(page: Page, list: string): Locator {
  return page.locator(`nldd-list[accessible-label="${list}"] > nldd-list-item`);
}

const teams = (page: Page) => rowsOf(page, 'Teams');
const matches = (page: Page) => rowsOf(page, 'Kanalen en gesprekken');
const team = (page: Page, label: string) =>
  teams(page).filter({ has: page.locator(`nldd-text-cell[text="${label}"]`) });
const input = (page: Page) => page.locator('nldd-search-field').locator('input');
const title = (page: Page, name: string) => page.getByRole('heading', { level: 1, name, exact: true });
const hide = (page: Page, name: string) => page.getByRole('button', { name: `${name} verbergen` });
const show = (page: Page, name: string) => page.getByRole('button', { name: `${name} tonen` });

const MINISTRY = 'Ministerie van Binnenlandse Zaken en Koninkrijksrelaties';

/** The panel has room for one tab. NLDD has the others in a menu. */
async function chooseServer(page: Page, name: string): Promise<void> {
  await page.getByRole('button', { name: 'Meer tabs' }).click();
  await page.getByRole('menuitem', { name, exact: true }).click();
}

/** A team too long to show at once, which wins from the one in stubMattermost. */
const channelName = (i: number) => `kanaal-${String(i).padStart(3, '0')}`;
async function stubManyChannels(page: Page): Promise<void> {
  await page.route('**/api/mm/targets**', (route) => route.fulfill({
    json: {
      items: Array.from({ length: 250 }, (_, i) => (
        { ...target, channel_id: `ch-${i}`, display_name: channelName(i) }
      )),
    },
  }));
}

// The focused control sits in the row's shadow root. The host still matches.
const hasFocus = (row: Locator) => row.evaluate((el) => el.matches(':focus-within'));

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('the menu leads on to the teams and their channels, over any page', async ({ page }) => {
    await stubMattermost(page);
    await login(page);
    await page.goto('/');

    await show(page, 'Menu').tap();
    await menu(page).getByRole('link', { name: 'Kanalen' }).tap();
    await expect(teams(page)).toHaveCount(3);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await team(page, MINISTRY).tap();
    await expect(page).toHaveURL(/\/$/);
    await rowsOf(page, MINISTRY).tap();
    await expect(page).toHaveURL(/\/kanalen\/a1\/ch-2$/);
    await expect(sheet(page)).toHaveCount(0);
  });

  test('Enter opens the filtered channel', async ({ page }) => {
    await stubMattermost(page);
    await login(page);
    await page.goto('/kanalen');
    await expect(teams(page)).toHaveCount(3);
    await expect(teams(page).getByRole('link')).toHaveCount(3);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

    await expect(input(page)).not.toBeFocused();
    await input(page).fill('noor');
    await expect(matches(page)).toHaveCount(1);
    await input(page).press('Enter');
    await expect(page).toHaveURL(/\/kanalen\/a1\/dm-1$/);
  });

  test('a team opens its channels, and from one the others come over it', async ({ page }) => {
    await stubMattermost(page);
    await login(page);
    await page.goto('/kanalen');

    await team(page, MINISTRY).tap();
    await expect(page).toHaveURL(/\/kanalen\/a1\/team\/t2$/);
    await expect(title(page, MINISTRY)).toBeFocused();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await rowsOf(page, MINISTRY).tap();
    await expect(page).toHaveURL(/\/kanalen\/a1\/ch-2$/);
    await expect(teams(page)).toHaveCount(0);

    // By way of the teams, over the channel, which stays until another is picked.
    await show(page, 'Kanalen').tap();
    await expect(sheet(page).getByRole('link', { name: /^Interbestuurlijke/ })).toHaveAttribute('aria-current', 'page');
    await sheet(page).getByRole('button', { name: 'Teams', exact: true }).tap();
    await team(page, 'Digitale Overheid').tap();
    await expect(page).toHaveURL(/\/kanalen\/a1\/ch-2$/);
    await sheet(page).getByRole('link', { name: /algemeen/ }).tap();
    await expect(page).toHaveURL(/\/kanalen\/a1\/ch-1$/);
    await expect(sheet(page)).toHaveCount(0);

    await page.goBack();
    await expect(page).toHaveURL(/\/kanalen\/a1\/ch-2$/);
    await page.goBack();
    await expect(title(page, MINISTRY)).toBeVisible();
    await page.getByRole('button', { name: 'Kanalen', exact: true }).tap();
    await expect(page).toHaveURL(/\/kanalen$/);
    await expect(teams(page)).toHaveCount(3);
  });

  test('the list over a channel starts at that channel, however far down', async ({ page }) => {
    await stubMattermost(page);
    await stubManyChannels(page);
    await login(page);
    await page.goto('/kanalen/a1/ch-180');
    await show(page, 'Kanalen').tap();
    const row = sheet(page).getByRole('link', { name: channelName(180) });
    await expect(row).toBeInViewport({ ratio: 1 });
    await expect(async () => {
      const bar = (await sheet(page).locator('nldd-top-title-bar').boundingBox())!;
      const { y, height } = (await row.boundingBox())!;
      expect(y).toBeGreaterThanOrEqual(bar.y + bar.height);
      expect(y + height).toBeLessThanOrEqual(844);
    }).toPass();
  });

  test('a query without matches says so', async ({ page }) => {
    await stubMattermost(page);
    await login(page);
    await page.goto('/kanalen');
    const status = page.getByTestId('channel-filter-status');
    await expect(status).toBeEmpty();
    await input(page).fill('zzz');
    const sentence = 'Geen kanaal of gesprek gevonden voor "zzz".';
    await expect(page.locator('nldd-inline-dialog').getByText(sentence)).toBeVisible();
    // Focus stays in the field, so a screen reader hears it from the live region.
    await expect(status).toHaveText(sentence);
    await expect(status).toHaveRole('status');
  });
});

test('g then k opens the picker with the cursor in the search field', async ({ page }) => {
  await stubMattermost(page);
  await login(page);
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: 'Postvak' })).toBeVisible();

  await page.keyboard.press('g');
  await page.keyboard.press('k');
  await expect(page).toHaveURL(/\/kanalen$/);
  await expect(input(page)).toBeFocused();
});

test('"/" goes to the search over all channels, and leaves no list filter open elsewhere', async ({ page }) => {
  await stubMattermost(page);
  await login(page);
  await page.goto('/kanalen');
  await expect(input(page)).toBeFocused();
  await title(page, 'Teams').click();
  await expect(input(page)).not.toBeFocused();
  await page.keyboard.press('/');
  await expect(input(page)).toBeFocused();

  // From a channel as well, also when its panel was hidden.
  await team(page, MINISTRY).click();
  await hide(page, 'Teams').click();
  await expect(teams(page)).toHaveCount(0);
  await page.keyboard.press('/');
  await expect(input(page)).toBeFocused();
  await expect(page).toHaveURL(/\/kanalen\/a1\/team\/t2$/);

  await title(page, MINISTRY).click();
  await page.keyboard.press('g');
  await page.keyboard.press('t');
  await expect(page).toHaveURL(/\/nog-te-doen$/);
  await expect(title(page, 'Doe nu')).toBeVisible();
  await expect(page.locator('input:focus')).toHaveCount(0);
});

test('a team adds a panel with its channels, and a channel opens beside both', async ({ page }) => {
  await stubMattermost(page);
  await login(page);
  await page.goto('/kanalen');
  await page.evaluate(() => { (window as unknown as { kept: boolean }).kept = true; });
  await expect(mainPage(page).getByText('Kies een team')).toBeVisible();
  await expect(panel(page, 'Kanalen')).toHaveCount(0);

  await team(page, 'Digitale Overheid').click();
  await expect(page).toHaveURL(/\/kanalen\/a1\/team\/t1$/);
  await expect(page.getByRole('group', { name: 'Digitale Overheid' })).toBeFocused();
  await expect(title(page, 'Digitale Overheid')).toBeVisible();
  await expect(mainPage(page).getByText('Kies een kanaal of gesprek')).toBeVisible();
  await expect(team(page, 'Digitale Overheid').getByRole('link')).toHaveAttribute('aria-current', 'page');

  const channel = panel(page, 'Kanalen').getByRole('link', { name: /algemeen/ });
  await channel.click();
  await expect(page).toHaveURL(/\/kanalen\/a1\/ch-1$/);
  await expect(channel).toHaveAttribute('aria-current', 'page');
  await expect(panel(page, 'Teams')).toBeVisible();
  await expect(menu(page).getByRole('link', { name: 'Kanalen', exact: true })).toHaveAttribute('aria-current', 'page');
  await expect(panel(page, 'Kanalen').getByRole('button', { name: 'Teams', exact: true })).toHaveCount(0);

  await page.goBack();
  await expect(title(page, 'Digitale Overheid')).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { kept?: boolean }).kept)).toBe(true);
});

test('the panels say how much is unread, without what is only on Meelezen in the team', async ({ page }) => {
  await stubMattermost(page);
  const unread = {
    channel_type: 'O',
    participant_ids: [],
    team_id: 't1',
    team_display_name: 'Digitale Overheid',
    team_name: 'rijk',
    mention_count: 0,
    muted: false,
    auto_follow_threads: false,
    threads: [],
    priority: 'top',
    priority_source: 'default',
    last_activity_at: 0,
  };
  await page.route('**/api/mm/unread?*', (route) => route.fulfill({
    json: {
      items: [
        { ...unread, channel_id: 'dm-1', display_name: 'Noor Bakker', channel_type: 'D', team_id: null, unread_count: 5, mention_count: 2 },
        { ...unread, channel_id: 'ch-1', display_name: 'algemeen', unread_count: 120 },
        { ...unread, channel_id: 'ch-3', display_name: 'random', unread_count: 30, priority: 'feed' },
      ],
    },
  }));
  await page.route('**/api/mm/targets**', (route) => route.fulfill({
    json: {
      items: [
        { ...target, channel_id: 'ch-1', display_name: 'algemeen' },
        { ...target, channel_id: 'ch-3', display_name: 'random' },
        { ...target, channel_id: 'dm-1', kind: 'conversation', channel_type: 'D', display_name: 'Noor Bakker', username: 'noor', team_id: null, team_display_name: null },
      ],
    },
  }));
  await login(page);
  await page.goto('/kanalen');
  await expect(team(page, 'Digitale Overheid').getByRole('link')).toHaveAccessibleName(/120 ongelezen$/);
  await expect(team(page, 'Directe berichten').getByRole('link')).toHaveAccessibleName(/2 vermeldingen$/);

  await team(page, 'Digitale Overheid').click();
  const channels = panel(page, 'Kanalen');
  await expect(channels.getByRole('link', { name: /algemeen/ })).toHaveAccessibleName(/120 ongelezen$/);
  await expect(channels.getByRole('link', { name: /random/ })).toHaveAccessibleName(/30 ongelezen$/);
  const sidebar = (await channels.boundingBox())!;
  for (const row of await rowsOf(page, 'Digitale Overheid').locator('nldd-badge, nldd-text-cell').all()) {
    const box = (await row.boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(sidebar.x + sidebar.width);
  }
});

test('each panel hides by itself, stays hidden after a reload, and comes back', async ({ page }) => {
  await stubMattermost(page);
  await login(page);
  await page.goto('/kanalen/a1/ch-1');
  await expect(panel(page, 'Kanalen').getByRole('link', { name: /algemeen/ })).toBeVisible();
  const { width: narrow } = (await mainPage(page).boundingBox())!;

  await hide(page, 'Teams').click();
  await expect(panel(page, 'Teams')).toHaveCount(0);
  await expect(panel(page, 'Kanalen').getByRole('button', { name: 'Teams tonen' })).toBeFocused();
  await hide(page, 'Kanalen').click();
  await expect(panel(page, 'Kanalen')).toHaveCount(0);
  const channels = mainPage(page).getByRole('button', { name: 'Kanalen tonen' });
  await expect(channels).toBeFocused();
  await expect(menu(page).getByRole('link', { name: 'Postvak', exact: true })).toBeVisible();
  expect((await mainPage(page).boundingBox())!.width).toBeGreaterThan(narrow);

  await page.reload();
  await expect(channels).toBeVisible();
  await expect(page.getByRole('button', { name: / verbergen$/ })).toHaveText(['Menu verbergen']);
  const shown = page.getByRole('button', { name: / tonen$/ });
  await hide(page, 'Menu').click();
  await expect(shown).toHaveCount(2);
  await expect(show(page, 'Menu')).toBeFocused();

  // Each step brings back the panel right before it, and the menu stays one click away.
  await channels.click();
  await expect(hide(page, 'Kanalen')).toBeFocused();
  await panel(page, 'Kanalen').getByRole('button', { name: 'Teams tonen' }).click();
  await expect(hide(page, 'Teams')).toBeFocused();
  await expect(shown).toHaveCount(1);
  await panel(page, 'Teams').getByRole('button', { name: 'Menu tonen' }).click();
  await expect(page.getByRole('button', { name: / verbergen$/ })).toHaveCount(3);
  await expect(shown).toHaveCount(0);

  // Hiding the menu leaves the button of the teams where it is in their panel.
  const inPanel = async () =>
    (await hide(page, 'Teams').boundingBox())!.x - (await panel(page, 'Teams').boundingBox())!.x;
  const before = await inPanel();
  await hide(page, 'Menu').click();
  await expect(show(page, 'Menu')).toBeFocused();
  expect(await inPanel()).toBe(before);

  await hide(page, 'Teams').click();
  // To pick a team there have to be teams.
  await page.goto('/kanalen');
  await expect(teams(page)).toHaveCount(3);
  await expect(hide(page, 'Teams')).toHaveCount(0);
});

test('the teams give way where three panels do not fit, and come back with the room', async ({ page }) => {
  await stubMattermost(page);
  await login(page);
  // The menu with its line, and the three widths of routes/Kanalen.vue.
  const fits = 249 + 248 + 280 + 440;
  await page.setViewportSize({ width: fits, height: 800 });
  await page.goto('/kanalen/a1/ch-1');
  await expect(teams(page)).toHaveCount(3);

  await page.setViewportSize({ width: fits - 1, height: 800 });
  await expect(teams(page)).toHaveCount(0);
  await expect(rowsOf(page, 'Digitale Overheid')).toBeVisible();
  // Without the menu there is room, and focus goes with the button to the teams.
  await hide(page, 'Menu').click();
  await expect(teams(page)).toHaveCount(3);
  await expect(panel(page, 'Teams').getByRole('button', { name: 'Menu tonen' })).toBeFocused();
  await show(page, 'Menu').click();
  await expect(teams(page)).toHaveCount(0);
  await expect(hide(page, 'Menu')).toBeFocused();

  await panel(page, 'Kanalen').getByRole('button', { name: 'Teams', exact: true }).click();
  await expect(page).toHaveURL(/\/kanalen$/);
  await expect(teams(page)).toHaveCount(3);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(fits - 1);
});

test('a team shows its logo, or its initials when it has none', async ({ page }) => {
  await stubMattermost(page);
  const pixel = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
    'base64',
  );
  await page.route('**/api/mm/team-image/**', (route) =>
    new URL(route.request().url()).pathname.endsWith('/t1')
      ? route.fulfill({ contentType: 'image/png', body: pixel })
      : route.fulfill({ status: 404, json: { error: 'not found' } }));
  await login(page);
  await page.goto('/kanalen');

  const logo = team(page, 'Digitale Overheid').locator('nldd-avatar');
  await expect(logo.locator('img')).toBeVisible();
  await expect(logo.locator('img')).toHaveAttribute('src', '/api/mm/team-image/t1?account_id=a1');
  const without = team(page, MINISTRY).locator('nldd-avatar');
  await expect(without).toContainText('MK');
  await expect(without.locator('img')).toHaveCount(0);
  // Bigger than the 20px of a Postvak row, and every name starts on one line.
  expect((await logo.boundingBox())!.width).toBe(32);
  const lefts = await teams(page).locator('nldd-text-cell').evaluateAll(
    (cells) => cells.map((c) => Math.round(c.getBoundingClientRect().left)),
  );
  expect(new Set(lefts).size).toBe(1);
});

test('arrow down in the search field goes into the list', async ({ page }) => {
  await stubMattermost(page);
  await login(page);
  await page.goto('/kanalen');
  await expect(input(page)).toBeFocused();
  // The field has the focus before the list is drawn.
  await expect(team(page, 'Digitale Overheid')).toBeVisible();

  await page.keyboard.press('ArrowDown');
  await expect(team(page, 'Digitale Overheid').getByRole('link')).toBeFocused();

  await input(page).fill('alg');
  await input(page).press('ArrowDown');
  await expect(matches(page).getByRole('link', { name: /algemeen/ })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/kanalen\/a1\/ch-1$/);
  await expect(input(page)).toHaveValue('alg');
});

test.describe('with two servers', () => {
  test.beforeEach(async ({ page }) => {
    await stubMattermost(page);
    // Registered later, so these win from the stubs above.
    await page.route('**/api/accounts', (route) => route.fulfill({
      json: { accounts: [account('a1', 'Rijksoverheid'), account('a2', 'Gemeente')] },
    }));
    await page.route('**/api/mm/targets?account_id=a2', (route) => route.fulfill({
      json: {
        items: [{
          ...target, channel_id: 'ch-9', display_name: 'raad', team_id: 't9', team_display_name: 'Griffie',
        }],
      },
    }));
    await login(page);
  });

  test('a tab shows one server, and the search stays within it', async ({ page }) => {
    await page.goto('/kanalen');
    const tab = (name: string) => page.getByRole('tab', { name, exact: true });
    await expect(tab('Alle servers')).toHaveAttribute('aria-selected', 'true');
    await expect(teams(page)).toHaveCount(4);
    await expect(team(page, 'Griffie')).toContainText('Gemeente');

    await chooseServer(page, 'Gemeente');
    await expect(tab('Gemeente')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('tabpanel', { name: 'Gemeente' })).toBeVisible();
    await expect(teams(page)).toHaveCount(1);
    await expect(team(page, 'Griffie')).not.toContainText('Gemeente');

    await input(page).fill('algemeen');
    await expect(
      page.locator('nldd-inline-dialog').getByText('Geen kanaal of gesprek gevonden voor "algemeen" op Gemeente.'),
    ).toBeVisible();
    await expect(page.getByText('Probeer een ander woord, of kijk onder "Alle servers".')).toBeVisible();
    await input(page).fill('raad');
    await expect(matches(page)).toHaveCount(1);

    await chooseServer(page, 'Alle servers');
    await input(page).fill('algemeen');
    await expect(matches(page).getByRole('link', { name: /algemeen/ })).toBeVisible();
  });

  test('the chosen server is remembered, and shared with the Postvak', async ({ page }) => {
    await page.goto('/kanalen');
    await chooseServer(page, 'Gemeente');
    await expect(teams(page)).toHaveCount(1);

    await page.reload();
    await expect(page.getByRole('tab', { name: 'Gemeente', exact: true })).toHaveAttribute('aria-selected', 'true');
    await expect(teams(page)).toHaveCount(1);

    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1, name: 'Postvak' })).toBeVisible();
    await expect(page.getByRole('tab', { name: /^Gemeente/ })).toHaveAttribute('aria-selected', 'true');
  });
});

test.describe('a team with 250 channels', () => {
  const rows = (page: Page) => rowsOf(page, 'Digitale Overheid');
  const row = (page: Page, i: number) => rows(page).getByRole('link', { name: channelName(i) });
  const listTop = (page: Page) =>
    panel(page, 'Kanalen').evaluate((el) => (el as unknown as { scrollTarget: Element }).scrollTarget.scrollTop);

  test.beforeEach(async ({ page }) => {
    await stubMattermost(page);
    await stubManyChannels(page);
    await login(page);
  });

  test('opening a channel leaves the list where it is, in a new tab too', async ({ page, context }) => {
    await page.goto('/kanalen/a1/team/t1');
    await row(page, 80).scrollIntoViewIfNeeded();
    const before = await listTop(page);
    expect(before).toBeGreaterThan(1000);

    const newTab = context.waitForEvent('page');
    await row(page, 80).click({ modifiers: ['ControlOrMeta'] });
    await newTab;
    await expect(page).toHaveURL(/\/team\/t1$/);
    expect(await listTop(page)).toBe(before);

    await row(page, 80).click();
    await expect(page).toHaveURL(/\/kanalen\/a1\/ch-80$/);
    await expect(row(page, 80)).toHaveAttribute('aria-current', 'page');
    expect(await listTop(page)).toBe(before);
    await page.goBack();
    await expect(title(page, 'Digitale Overheid')).toBeVisible();
    expect(await listTop(page)).toBe(before);
  });

  test('shows the channel that was opened from elsewhere, however far down', async ({ page }) => {
    await page.goto('/kanalen/a1/ch-180');
    await expect(row(page, 180)).toBeInViewport({ ratio: 1 });
    await expect(rows(page)).toHaveCount(200);

    await input(page).fill('kanaal-240');
    await input(page).press('Enter');
    await expect(page).toHaveURL(/\/kanalen\/a1\/ch-240$/);
    await expect(row(page, 240)).toBeInViewport({ ratio: 1 });
  });

  test('"Toon meer" moves focus to the first new row, in the team and under the matches', async ({ page }) => {
    await page.goto('/kanalen/a1/team/t1');
    const more = (name: 'Teams' | 'Kanalen') => panel(page, name).getByRole('button', { name: 'Toon meer' });
    await expect(rows(page)).toHaveCount(100);
    await more('Kanalen').click();
    await expect(rows(page)).toHaveCount(200);
    await expect.poll(() => hasFocus(rows(page).nth(100))).toBe(true);
    await more('Kanalen').click();
    await expect(rows(page)).toHaveCount(250);
    await expect.poll(() => hasFocus(rows(page).nth(200))).toBe(true);
    await expect(more('Kanalen')).toHaveCount(0);

    await input(page).fill('kanaal');
    await expect(matches(page)).toHaveCount(100);
    await more('Teams').click();
    await expect(matches(page)).toHaveCount(200);
    await expect.poll(() => hasFocus(matches(page).nth(100))).toBe(true);
  });
});

// One at a time, where the list is the page and scrolls with the document.
test.describe('a team with 250 channels on a narrow screen', () => {
  test.use({ viewport: { width: 900, height: 720 } });

  const row = (page: Page, i: number) => page.getByRole('link', { name: channelName(i) });

  test.beforeEach(async ({ page }) => {
    await stubMattermost(page);
    await stubManyChannels(page);
    await login(page);
    await page.goto('/kanalen');
    await team(page, 'Digitale Overheid').click();
    await expect(row(page, 0)).toBeVisible();
  });

  test('over a channel the list starts at that channel', async ({ page }) => {
    await row(page, 80).scrollIntoViewIfNeeded();
    expect(await scrollTop(page)).toBeGreaterThan(1000);
    await row(page, 80).click();
    await expect(page).toHaveURL(/\/kanalen\/a1\/ch-80$/);
    await show(page, 'Kanalen').click();
    await expect(sheet(page).getByRole('link', { name: channelName(80) })).toBeInViewport();
    await expect(sheet(page).getByRole('link', { name: channelName(0) })).not.toBeInViewport();
  });

  test('the way back from a channel returns to the row it was opened from', async ({ page }) => {
    await row(page, 80).scrollIntoViewIfNeeded();
    await row(page, 80).click();
    await expect(page).toHaveURL(/\/kanalen\/a1\/ch-80$/);
    await page.goBack();
    await expect(page).toHaveURL(/\/team\/t1$/);
    await expect(row(page, 80)).toBeInViewport();
  });

  test('the way back from a match returns to the search and the row it was opened from', async ({ page }) => {
    await page.goBack();
    await input(page).fill('kanaal-0');
    await row(page, 80).scrollIntoViewIfNeeded();
    expect(await scrollTop(page)).toBeGreaterThan(1000);

    await row(page, 80).click();
    await expect(page).toHaveURL(/\/kanalen\/a1\/ch-80$/);
    await page.goBack();
    await expect(page).toHaveURL(/\/kanalen$/);
    await expect(input(page)).toHaveValue('kanaal-0');
    await expect(row(page, 80)).toBeInViewport();
  });

  /** How much taller the window gets, so a page can no longer reach where it was left. */
  const GROW = 400;
  const FRAMES = 60;

  async function growWindow(page: Page): Promise<void> {
    const { width, height } = page.viewportSize()!;
    await page.setViewportSize({ width, height: height + GROW });
  }

  /** Samples [scrollTop, page height] per frame from now, and goes back. */
  async function backWithTrace(page: Page): Promise<[number, number][]> {
    await page.evaluate((frames) => {
      const trace: [number, number][] = [];
      (window as unknown as { scrollTrace: typeof trace }).scrollTrace = trace;
      const sample = (): void => {
        const { scrollTarget: el } = document.querySelector<Element & { scrollTarget: Element }>(
          'nldd-page[slot="main"]',
        )!;
        trace.push([el.scrollTop, el.scrollHeight]);
        if (trace.length < frames) requestAnimationFrame(sample);
      };
      requestAnimationFrame(sample);
      history.back();
    }, FRAMES);
    const read = () => page.evaluate(() => (window as unknown as { scrollTrace: [number, number][] }).scrollTrace);
    await expect.poll(async () => (await read()).length).toBe(FRAMES);
    return read();
  }

  /** The list at its end, left with a shortcut so that nothing scrolls on the way out. */
  async function leaveAtTheEnd(page: Page): Promise<void> {
    await scrollPageToEnd(page);
    expect(await scrollTop(page)).toBeGreaterThan(1000);
    await page.keyboard.press('g');
    await page.keyboard.press('l');
    await expect(page).toHaveURL(/\/leeslijst$/);
  }

  test('a list that came back shorter is at its end as soon as it is drawn', async ({ page }) => {
    await leaveAtTheEnd(page);
    await growWindow(page);

    const trace = await backWithTrace(page);
    await expect(page).toHaveURL(/\/team\/t1$/);
    const end = await scrollMax(page);
    const drawn = trace.findIndex(([, height]) => height > end);
    expect(drawn).toBeGreaterThanOrEqual(0);
    // A few frames of room for a busy machine, well under the half second a restore may wait.
    const soon = trace.slice(drawn, drawn + 10).map(([top]) => top);
    expect(Math.max(...soon)).toBeGreaterThanOrEqual(end - 2);
    expect(await scrollTop(page)).toBeGreaterThanOrEqual(end - 2);
  });

  test('a reader who scrolls right after going back is left where they scrolled to', async ({ page }) => {
    await leaveAtTheEnd(page);
    await growWindow(page);

    await page.goBack();
    await expect(row(page, 99)).toBeAttached();
    await page.mouse.move(600, 400);
    await page.mouse.wheel(0, -300);
    // Nothing moves the page from here on: not for the half second a restore may wait.
    const place = () => scrollTop(page);
    await page.waitForTimeout(150);
    const scrolledTo = await place();
    await page.waitForTimeout(800);
    expect(await place()).toBe(scrolledTo);
  });

  test('going back twice in a row opens the page it ends on at its own place', async ({ page }) => {
    const listEnd = await scrollMax(page);
    await page.keyboard.press('g');
    await page.keyboard.press('s');
    await expect(page).toHaveURL(/\/instellingen$/);
    await page.waitForLoadState('networkidle');
    await scrollPageToEnd(page);
    const left = await scrollTop(page);
    // Out of reach for the settings page in a taller window, within reach of the list.
    expect(left).toBeGreaterThan(0);
    expect(left).toBeLessThan(listEnd - GROW);
    await page.keyboard.press('g');
    await page.keyboard.press('l');
    await expect(page).toHaveURL(/\/leeslijst$/);
    await growWindow(page);

    // The second step comes while the settings page still waits to grow back.
    await page.evaluate(() => {
      history.back();
      setTimeout(() => history.back(), 150);
    });
    await expect(page).toHaveURL(/\/team\/t1$/);
    await expect(row(page, 0)).toBeVisible();
    await page.waitForTimeout(800);
    expect(await scrollTop(page)).toBe(0);
  });
});

test.describe('arranged as in Mattermost', () => {
  const category = (id: string, overrides: Partial<SidebarCategory>): SidebarCategory => ({
    id, kind: 'custom', display_name: '', sorting: 'alpha', collapsed: false, channel_ids: [], ...overrides,
  });
  const sidebar: Sidebar = {
    // Not by name, and with a team the reader has left.
    team_order: ['t3', 'weg', 't1'],
    teams: [
      {
        team_id: 't1',
        categories: [
          category('fav', { kind: 'favorites', display_name: 'Favorites', channel_ids: ['design', 'dm-1'] }),
          category('pro', {
            display_name: 'Projecten', sorting: 'manual', channel_ids: ['zeearend', 'gearchiveerd', 'havik'],
          }),
          category('ch', { kind: 'channels', display_name: 'Channels' }),
          category('rec', {
            display_name: 'Recent', sorting: 'recent', collapsed: true, channel_ids: ['oud', 'nieuw'],
          }),
        ],
      },
      { team_id: 't3', categories: [category('ch3', { kind: 'channels', channel_ids: ['ops'] })] },
    ],
  };

  test.beforeEach(async ({ page }) => {
    await stubMattermost(page);
    // Registered later, so these win from the stubs above.
    await page.route('**/api/mm/sidebar?*', (route) => route.fulfill({ json: sidebar }));
    const channel = (id: string, overrides = {}) =>
      ({ ...target, channel_id: id, display_name: id, ...overrides });
    await page.route('**/api/mm/targets**', (route) => route.fulfill({
      json: {
        items: [
          channel('design'),
          channel('havik'),
          channel('zeearend'),
          channel('algemeen', { muted: true }),
          channel('sprint 10'),
          channel('sprint 2'),
          channel('oud', { last_post_at: 1 }),
          channel('nieuw', { last_post_at: 9 }),
          channel('beheer', { team_id: 't2', team_display_name: 'Beheer' }),
          channel('ops', { team_id: 't3', team_display_name: 'Zeven Provincien' }),
          ...['dm-1', 'dm-2'].map((id) => channel(id, {
            kind: 'conversation', channel_type: 'D', team_id: null, team_display_name: null,
          })),
        ],
      },
    }));
    await login(page);
  });

  const TEAM = '/kanalen/a1/team/t1';
  const labels = (rows: Locator) =>
    rows.evaluateAll((items) => items.map((item) =>
      item.querySelector(':scope > nldd-title-cell, :scope > nldd-text-cell')?.getAttribute('text')));
  const sections = (page: Page) => page.locator('nldd-list[type="tree"] > nldd-list-item');
  const section = (page: Page, name: string) =>
    sections(page).filter({ has: page.locator(`:scope > nldd-title-cell[text="${name}"]`) });
  const channelsIn = (page: Page, name: string) => section(page, name).locator(':scope > nldd-list-item');
  const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
  const link = (page: Page, name: string) => page.getByRole('link', { name, exact: true });

  test('teams, sections and channels stand in the order of the reader', async ({ page }) => {
    await page.goto('/kanalen');
    await expect(teams(page)).toHaveCount(4);
    expect(await labels(teams(page)))
      .toEqual(['Zeven Provincien', 'Digitale Overheid', 'Beheer', 'Directe berichten']);

    await team(page, 'Digitale Overheid').getByRole('link').click();
    // The name of the section is the name a screen reader hears for the branch.
    await expect(button(page, 'Projecten')).toHaveAttribute('aria-expanded', 'true');
    await expect(button(page, 'Recent')).toHaveAttribute('aria-expanded', 'false');
    await expect(section(page, 'Projecten')).toHaveRole('treeitem');
    expect(await labels(sections(page))).toEqual(['Favorieten', 'Projecten', 'Kanalen', 'Recent']);

    expect(await labels(channelsIn(page, 'Favorieten'))).toEqual(['design']);
    expect(await labels(channelsIn(page, 'Projecten'))).toEqual(['zeearend', 'havik']);
    expect(await labels(channelsIn(page, 'Kanalen'))).toEqual(['sprint 2', 'sprint 10', 'algemeen']);
    expect(await labels(channelsIn(page, 'Recent'))).toEqual(['nieuw', 'oud']);
    await expect(link(page, 'nieuw')).toHaveCount(0);

    await team(page, 'Directe berichten').getByRole('link').click();
    await expect(button(page, 'Overige gesprekken')).toBeVisible();
    expect(await labels(sections(page))).toEqual(['Favorieten', 'Overige gesprekken']);
    // One category: its channel stands right under the team.
    await team(page, 'Zeven Provincien').getByRole('link').click();
    await expect(link(page, 'ops')).toBeVisible();
    await expect(sections(page)).toHaveCount(0);
  });

  test('the mouse folds a section, which stays folded after a reload', async ({ page }) => {
    await page.goto(TEAM);
    await expect(link(page, 'zeearend')).toBeVisible();

    await button(page, 'Projecten').click();
    await expect(button(page, 'Projecten')).toHaveAttribute('aria-expanded', 'false');
    await expect(link(page, 'zeearend')).toHaveCount(0);
    await expect(link(page, 'design')).toBeVisible();
    await button(page, 'Recent').click();
    await expect(link(page, 'nieuw')).toBeVisible();

    await page.reload();
    await expect(button(page, 'Projecten')).toHaveAttribute('aria-expanded', 'false');
    await expect(link(page, 'nieuw')).toBeVisible();
  });

  test('the arrow keys walk the sections and their channels, and fold a section', async ({ page }) => {
    await page.goto(TEAM);
    const press = async (key: string, focused: Locator) => {
      await page.keyboard.press(key);
      await expect(focused).toBeFocused();
    };
    const favorites = button(page, 'Favorieten');
    await expect(favorites).toBeVisible();

    await favorites.focus();
    await press('ArrowRight', link(page, 'design'));
    // Out to the section, fold it, and past it to the next one.
    await press('ArrowLeft', favorites);
    await press('ArrowLeft', favorites);
    await expect(favorites).toHaveAttribute('aria-expanded', 'false');
    await press('ArrowDown', button(page, 'Projecten'));
    await press('ArrowDown', link(page, 'zeearend'));
    await press('ArrowUp', button(page, 'Projecten'));
    await press('ArrowUp', favorites);
    await press('ArrowRight', favorites);
    await expect(favorites).toHaveAttribute('aria-expanded', 'true');
    await press('Space', favorites);
    await expect(favorites).toHaveAttribute('aria-expanded', 'false');

    await press('End', button(page, 'Recent'));
    await press('Home', favorites);
    await press('ArrowDown', button(page, 'Projecten'));
    await press('ArrowDown', link(page, 'zeearend'));
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/kanalen\/a1\/zeearend$/);
  });

  test('a channel in a section opens beside it, marked in the list', async ({ page }) => {
    await page.goto(TEAM);
    await link(page, 'havik').click();
    await expect(page).toHaveURL(/\/kanalen\/a1\/havik$/);
    await expect(channelsIn(page, 'Projecten').and(page.locator('[aria-current="page"]'))).toHaveAttribute('href', /havik$/);
    await expect(button(page, 'Projecten')).toHaveAttribute('aria-expanded', 'true');
  });

  test('"Toon meer" belongs to its section, and a channel further down is found', async ({ page }) => {
    const ids = Array.from({ length: 150 }, (_, i) => channelName(i));
    await page.route('**/api/mm/targets**', (route) => route.fulfill({
      json: {
        items: [...ids, 'design'].map((id) => ({ ...target, channel_id: id, display_name: id })),
      },
    }));
    await page.goto(TEAM);
    const rows = channelsIn(page, 'Kanalen');
    await expect(rows).toHaveCount(101);
    await rows.last().click();
    await expect(rows).toHaveCount(150);
    await expect(link(page, 'kanaal-100')).toBeFocused();
    await expect(button(page, 'Kanalen')).toHaveAttribute('aria-expanded', 'true');

    await page.goto('/kanalen/a1/kanaal-140');
    await expect(link(page, 'kanaal-140')).toBeInViewport();
  });

  test('the lists wait for the arrangement and the search does not', async ({ page }) => {
    let answer!: () => void;
    const asked = new Promise<void>((resolve) => { answer = resolve; });
    await page.route('**/api/mm/sidebar?*', async (route) => {
      await asked;
      await route.fulfill({ json: sidebar });
    });
    await page.goto('/kanalen');
    await input(page).fill('design');
    await expect(matches(page)).toHaveCount(1);
    await input(page).fill('');
    await expect(page.locator('nldd-activity-indicator[text="Kanalen laden..."]')).toHaveCount(1);
    await expect(teams(page)).toHaveCount(0);

    answer();
    await expect(teams(page)).toHaveCount(4);
    expect((await labels(teams(page)))[0]).toBe('Zeven Provincien');
    await expect(page.locator('nldd-activity-indicator')).toHaveCount(0);
  });

  test('without an arrangement everything goes by name, also while it is asked again', async ({ page }) => {
    let calls = 0;
    let answer!: () => void;
    const released = new Promise<void>((resolve) => { answer = resolve; });
    await page.route('**/api/mm/sidebar?*', async (route) => {
      calls += 1;
      // The first request and its two retries.
      if (calls <= 3) return route.fulfill({ status: 502, json: { detail: 'Mattermost gaf een fout terug (X).' } });
      await released;
      return route.fulfill({ json: sidebar });
    });
    const byName = ['Beheer', 'Digitale Overheid', 'Zeven Provincien', 'Directe berichten'];
    await page.goto(TEAM);
    // One and two seconds apart.
    await expect(teams(page)).toHaveCount(4, { timeout: 15_000 });
    expect(await labels(teams(page))).toEqual(byName);
    expect(await labels(rowsOf(page, 'Digitale Overheid'))).toEqual([
      'algemeen', 'design', 'havik', 'nieuw', 'oud', 'sprint 2', 'sprint 10', 'zeearend',
    ]);
    await expect(page.locator('nldd-banner')).toHaveCount(0);

    await menu(page).getByRole('link', { name: 'Notities' }).click();
    await expect(page).toHaveURL(/\/notities$/);
    await page.goBack();
    await expect.poll(() => calls).toBe(4);
    expect(await labels(teams(page))).toEqual(byName);

    answer();
    await expect.poll(async () => (await labels(teams(page)))[0]).toBe('Zeven Provincien');
  });

  test.describe('on a phone', () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

    test('a section fits, whatever its name', async ({ page }) => {
      const long = 'Interbestuurlijkesamenwerkingsovereenkomstenenverantwoordingsrapportages';
      await page.route('**/api/mm/sidebar?*', (route) => route.fulfill({
        json: {
          team_order: [],
          teams: [{
            team_id: 't1', categories: [category('x', { display_name: long, channel_ids: ['design'] })],
          }],
        },
      }));
      await page.goto(TEAM);
      await expect(link(page, 'design')).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
      await button(page, long).tap();
      await expect(link(page, 'design')).toHaveCount(0);
    });
  });
});
