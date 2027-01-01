/**
 * E2E for the channel overview (`/kanalen`). Mattermost is stubbed at the network
 * boundary, same convention as postvak.spec.ts.
 */
import type { Locator, Page } from '@playwright/test';

import { login } from './fixtures/login';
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

function groups(page: Page): Locator {
  return page.locator('nldd-list[type="tree"] > nldd-list-item');
}

function group(page: Page, label: string): Locator {
  return groups(page).filter({ has: page.locator(`nldd-text-cell[text="${label}"]`) });
}

/** The group's own button, which carries aria-expanded. Its channels are links. */
function groupButton(page: Page, label: string): Locator {
  return group(page, label).getByRole('button');
}

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('the menu leads to the picker, and Enter opens the filtered channel', async ({ page }) => {
    await stubMattermost(page);
    await login(page);
    await page.goto('/');

    await page.getByRole('button', { name: 'Menu', exact: true }).tap();
    await page.getByRole('menuitem', { name: 'Kanalen', exact: true }).tap();
    await expect(page).toHaveURL(/\/kanalen$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Kanalen' })).toBeVisible();

    await expect(page.getByRole('tree', { name: 'Kanalen en gesprekken' })).toBeVisible();
    // On the host: slotted rows are no DOM descendants of the tree role in its shadow root.
    const rows = page.locator('nldd-list').getByRole('link');
    await expect(groups(page)).toHaveCount(3);
    // Every team starts folded.
    await expect(rows).toHaveCount(0);
    await groupButton(page, 'Digitale Overheid').tap();
    await expect(group(page, 'Digitale Overheid').getByRole('link')).toHaveCount(1);
    await groupButton(page, 'Directe berichten').tap();
    await expect(group(page, 'Directe berichten').getByRole('link', { name: /Noor Bakker/ })).toBeVisible();
    await groupButton(page, 'Ministerie van Binnenlandse Zaken en Koninkrijksrelaties').tap();
    await expect(rows).toHaveCount(3);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

    const input = page.locator('nldd-search-field').locator('input');
    await expect(input).not.toBeFocused();
    await input.fill('noor');
    await expect(rows).toHaveCount(1);
    await input.press('Enter');
    await expect(page).toHaveURL(/\/kanalen\/a1\/dm-1$/);
  });

  test('a query without matches says so', async ({ page }) => {
    await stubMattermost(page);
    await login(page);
    await page.goto('/kanalen');
    const status = page.getByTestId('channel-filter-status');
    await expect(status).toBeEmpty();
    await page.locator('nldd-search-field').locator('input').fill('zzz');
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
  await expect(page.locator('nldd-search-field').locator('input')).toBeFocused();
});

test('"/" goes to the search field of the page, and leaves no list filter open elsewhere', async ({ page }) => {
  await stubMattermost(page);
  await login(page);
  await page.goto('/kanalen');
  const input = page.locator('nldd-search-field').locator('input');
  await expect(input).toBeFocused();
  await page.getByRole('heading', { level: 1, name: 'Kanalen' }).click();
  await expect(input).not.toBeFocused();

  await page.keyboard.press('/');
  await expect(input).toBeFocused();

  await page.getByRole('heading', { level: 1, name: 'Kanalen' }).click();
  await page.keyboard.press('g');
  await page.keyboard.press('t');
  await expect(page).toHaveURL(/\/nog-te-doen$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Nog te doen' })).toBeVisible();
  await expect(page.locator('input:focus')).toHaveCount(0);
});

test('a click on a row in a group opens its channel without reloading the app', async ({ page }) => {
  await stubMattermost(page);
  await login(page);
  await page.goto('/kanalen');
  await page.evaluate(() => { (window as unknown as { kept: boolean }).kept = true; });

  await groupButton(page, 'Digitale Overheid').click();
  await page.getByRole('link', { name: /algemeen/ }).click();
  await expect(page).toHaveURL(/\/kanalen\/a1\/ch-1$/);
  expect(await page.evaluate(() => (window as unknown as { kept?: boolean }).kept)).toBe(true);
});

test('every team starts folded, and an opened one stays open after a reload', async ({ page }) => {
  await stubMattermost(page);
  await login(page);
  await page.goto('/kanalen');
  const team = groupButton(page, 'Digitale Overheid');
  const channel = page.getByRole('link', { name: /algemeen/ });
  await expect(groups(page)).toHaveCount(3);
  for (const button of await groups(page).getByRole('button').all()) {
    await expect(button).toHaveAttribute('aria-expanded', 'false');
  }
  await expect(channel).toHaveCount(0);

  await team.click();
  await expect(team).toHaveAttribute('aria-expanded', 'true');
  await expect(channel).toBeVisible();

  await page.reload();
  await expect(team).toHaveAttribute('aria-expanded', 'true');
  await expect(channel).toBeVisible();
  await expect(groupButton(page, 'Directe berichten')).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByRole('link', { name: /Noor Bakker/ })).toHaveCount(0);

  await team.click();
  await expect(channel).toHaveCount(0);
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

  const logo = group(page, 'Digitale Overheid').locator('nldd-avatar');
  await expect(logo.locator('img')).toBeVisible();
  await expect(logo.locator('img')).toHaveAttribute('src', '/api/mm/team-image/t1?account_id=a1');
  const without = group(page, 'Ministerie van Binnenlandse Zaken en Koninkrijksrelaties').locator('nldd-avatar');
  await expect(without).toContainText('MK');
  await expect(without.locator('img')).toHaveCount(0);
  // Bigger than the 20px of a Postvak row, and the name starts on one line for every group.
  expect((await logo.boundingBox())!.width).toBe(32);
  const lefts = await groups(page).locator(':scope > nldd-text-cell').evaluateAll(
    (cells) => cells.map((c) => Math.round(c.getBoundingClientRect().left)),
  );
  expect(new Set(lefts).size).toBe(1);

  // A channel's icon sits under the logo and its name under the team's.
  const team = group(page, 'Digitale Overheid');
  await groupButton(page, 'Digitale Overheid').click();
  const row = team.locator(':scope > nldd-list-item').first();
  await expect(row.getByRole('link')).toBeVisible();
  const box = async (cell: Locator) => (await cell.boundingBox())!;
  const centre = async (cell: Locator) => {
    const b = await box(cell);
    return Math.round(b.x + b.width / 2);
  };
  expect(Math.round((await box(row.locator(':scope > nldd-text-cell'))).x)).toBe(lefts[0]);
  expect(await centre(row.locator(':scope > nldd-icon-cell').first())).toBe(await centre(logo));
});

test('arrow down in the search field goes into the list', async ({ page }) => {
  await stubMattermost(page);
  await login(page);
  await page.goto('/kanalen');
  const input = page.locator('nldd-search-field').locator('input');
  await expect(input).toBeFocused();
  // The field has the focus before the list is drawn.
  await expect(groupButton(page, 'Digitale Overheid')).toBeVisible();

  await page.keyboard.press('ArrowDown');
  await expect(groupButton(page, 'Digitale Overheid')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(groupButton(page, 'Ministerie van Binnenlandse Zaken en Koninkrijksrelaties')).toBeFocused();

  await input.fill('alg');
  await input.press('ArrowDown');
  await expect(page.getByRole('link', { name: /algemeen/ })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/kanalen\/a1\/ch-1$/);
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
    await expect(groups(page)).toHaveCount(4);
    await expect(group(page, 'Griffie').locator(':scope > nldd-text-cell'))
      .toHaveAttribute('supporting-text', 'Gemeente');

    await tab('Gemeente').click();
    await expect(tab('Gemeente')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('tabpanel', { name: 'Gemeente' })).toBeVisible();
    await expect(groups(page)).toHaveCount(1);
    await expect(group(page, 'Griffie').locator(':scope > nldd-text-cell'))
      .not.toHaveAttribute('supporting-text');

    const input = page.locator('nldd-search-field').locator('input');
    await input.fill('algemeen');
    await expect(
      page.locator('nldd-inline-dialog').getByText('Geen kanaal of gesprek gevonden voor "algemeen" op Gemeente.'),
    ).toBeVisible();
    await expect(page.getByText('Probeer een ander woord, of kijk onder "Alle servers".')).toBeVisible();
    await input.fill('raad');
    await expect(page.locator('nldd-list').getByRole('link')).toHaveCount(1);

    await tab('Alle servers').click();
    await input.fill('algemeen');
    await expect(page.locator('nldd-list').getByRole('link', { name: /algemeen/ })).toBeVisible();
  });

  test('the chosen server is remembered, and shared with the Postvak', async ({ page }) => {
    await page.goto('/kanalen');
    await page.getByRole('tab', { name: 'Gemeente', exact: true }).click();
    await expect(groups(page)).toHaveCount(1);

    await page.reload();
    await expect(page.getByRole('tab', { name: 'Gemeente', exact: true })).toHaveAttribute('aria-selected', 'true');
    await expect(groups(page)).toHaveCount(1);

    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1, name: 'Postvak' })).toBeVisible();
    await expect(page.getByRole('tab', { name: /^Gemeente/ })).toHaveAttribute('aria-selected', 'true');
  });
});

test('opening a channel does not fold its team', async ({ page }) => {
  await stubMattermost(page);
  await login(page);
  await page.goto('/kanalen');
  await groupButton(page, 'Digitale Overheid').click();
  await page.getByRole('link', { name: /algemeen/ }).click();
  await expect(page).toHaveURL(/\/kanalen\/a1\/ch-1$/);

  await page.goBack();
  await expect(groupButton(page, 'Digitale Overheid')).toHaveAttribute('aria-expanded', 'true');
});

test('the arrow keys walk the tree and fold a team', async ({ page }) => {
  await stubMattermost(page);
  await login(page);
  await page.goto('/kanalen');
  const team = groupButton(page, 'Digitale Overheid');
  const channel = page.getByRole('link', { name: /algemeen/ });

  await team.focus();
  await page.keyboard.press('ArrowRight');
  await expect(team).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('ArrowDown');
  await expect(channel).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(team).toBeFocused();

  await page.keyboard.press('ArrowLeft');
  await expect(team).toHaveAttribute('aria-expanded', 'false');
  await expect(team).toBeFocused();
  // Past the folded team, straight to the next one.
  await page.keyboard.press('ArrowDown');
  await expect(groupButton(page, 'Ministerie van Binnenlandse Zaken en Koninkrijksrelaties')).toBeFocused();
  await page.keyboard.press('ArrowUp');

  await page.keyboard.press('ArrowRight');
  await expect(team).toHaveAttribute('aria-expanded', 'true');
  await expect(channel).toBeVisible();
  await expect(team).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(channel).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/kanalen\/a1\/ch-1$/);
});

test.describe('a team with 250 channels', () => {
  const channelName = (i: number) => `kanaal-${String(i).padStart(3, '0')}`;

  test.beforeEach(async ({ page }) => {
    await stubMattermost(page);
    // Registered later, so it wins from the stub above.
    await page.route('**/api/mm/targets**', (route) => route.fulfill({
      json: {
        items: Array.from({ length: 250 }, (_, i) => (
          { ...target, channel_id: `ch-${i}`, display_name: channelName(i) }
        )),
      },
    }));
    await login(page);
    await page.goto('/kanalen');
    await page.getByRole('button', { name: 'Digitale Overheid' }).click();
    await expect(page.getByRole('link', { name: channelName(0) })).toBeVisible();
  });

  // The focused control sits in the row's shadow root. The host still matches.
  const hasFocus = (row: Locator) => row.evaluate((el) => el.matches(':focus-within'));

  test('opening a channel in a new tab leaves the list where it is', async ({ page, context }) => {
    // By name: the group holds a "Toon meer" button as well.
    const team = page.getByRole('button', { name: 'Digitale Overheid' });
    await expect(team).toHaveAttribute('aria-expanded', 'true');
    const row = page.getByRole('link', { name: channelName(80) });
    await row.scrollIntoViewIfNeeded();
    const before = await page.evaluate(() => window.scrollY);
    expect(before).toBeGreaterThan(0);

    const newTab = context.waitForEvent('page');
    await row.click({ modifiers: ['ControlOrMeta'] });
    await newTab;
    await expect(row).toBeFocused();
    await expect(team).not.toBeFocused();
    const after = await page.evaluate(() => window.scrollY);
    expect(Math.abs(after - before)).toBeLessThanOrEqual(1);
  });

  test('back from a channel returns to the row it was opened from', async ({ page }) => {
    const row = page.getByRole('link', { name: channelName(80) });
    await row.scrollIntoViewIfNeeded();
    expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(1000);

    await row.click();
    await expect(page).toHaveURL(/\/kanalen\/a1\/ch-80$/);
    await page.goBack();
    await expect(page).toHaveURL(/\/kanalen$/);
    await expect(row).toBeInViewport();
  });

  test('"Kanalen" above a channel returns to the filter and the row it was opened from', async ({ page }) => {
    const field = page.locator('nldd-search-field').locator('input');
    await field.fill('kanaal-0');
    const row = page.getByRole('link', { name: channelName(80) });
    await row.scrollIntoViewIfNeeded();
    expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(1000);

    await row.click();
    await expect(page).toHaveURL(/\/kanalen\/a1\/ch-80$/);
    await page.getByRole('button', { name: 'Kanalen', exact: true }).click();
    await expect(page).toHaveURL(/\/kanalen$/);
    await expect(field).toHaveValue('kanaal-0');
    await expect(row).toBeInViewport();

    // Opened from the menu it is a new list.
    await row.click();
    await expect(page).toHaveURL(/\/kanalen\/a1\/ch-80$/);
    await page.keyboard.press('g');
    await page.keyboard.press('k');
    await expect(page).toHaveURL(/\/kanalen$/);
    await expect(field).toHaveValue('');
  });

  test('a list opened in the place of a filtered one is a new list', async ({ page }) => {
    const field = page.locator('nldd-search-field').locator('input');
    const go = async (key: string, url: RegExp) => {
      await page.keyboard.press('g');
      await page.keyboard.press(key);
      await expect(page).toHaveURL(url);
    };
    await field.blur();
    await go('p', /\/$/);
    await go('k', /\/kanalen$/);
    await field.fill('kanaal-0');
    await page.getByRole('link', { name: channelName(80) }).click();
    await expect(page).toHaveURL(/\/kanalen\/a1\/ch-80$/);

    await page.evaluate(() => history.go(-2));
    await expect(page).toHaveURL(/\/$/);
    await go('k', /\/kanalen$/);
    await expect(field).toHaveValue('');
  });

  /** How much taller the window gets, so a page can no longer reach where it was left. */
  const GROW = 400;
  const FRAMES = 60;

  const scrollMax = (page: Page) =>
    page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight);

  async function growWindow(page: Page): Promise<void> {
    const { width, height } = page.viewportSize()!;
    await page.setViewportSize({ width, height: height + GROW });
  }

  /** Samples [scrollY, page height] per frame from now, and goes back. */
  async function backWithTrace(page: Page): Promise<[number, number][]> {
    await page.evaluate((frames) => {
      const trace: [number, number][] = [];
      (window as unknown as { scrollTrace: typeof trace }).scrollTrace = trace;
      const sample = (): void => {
        trace.push([window.scrollY, document.documentElement.scrollHeight]);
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
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(1000);
    await page.keyboard.press('g');
    await page.keyboard.press('l');
    await expect(page).toHaveURL(/\/leeslijst$/);
  }

  test('a list that came back shorter is at its end as soon as it is drawn', async ({ page }) => {
    await leaveAtTheEnd(page);
    await growWindow(page);

    const trace = await backWithTrace(page);
    await expect(page).toHaveURL(/\/kanalen$/);
    const end = await scrollMax(page);
    const drawn = trace.findIndex(([, height]) => height > end);
    expect(drawn).toBeGreaterThanOrEqual(0);
    // The restore and this trace share a frame, in either order.
    expect(trace[drawn + 2]![0]).toBeGreaterThanOrEqual(end - 2);
    expect(await page.evaluate(() => window.scrollY)).toBeGreaterThanOrEqual(end - 2);
  });

  test('a reader who scrolls right after going back is left where they scrolled to', async ({ page }) => {
    await leaveAtTheEnd(page);
    await growWindow(page);

    await page.goBack();
    await expect(page.getByRole('link', { name: channelName(99) })).toBeAttached();
    await page.mouse.move(600, 400);
    await page.mouse.wheel(0, -300);
    // Nothing moves the page from here on: not for the half second a restore may wait.
    const place = () => page.evaluate(() => window.scrollY);
    await page.waitForTimeout(150);
    const scrolledTo = await place();
    await page.waitForTimeout(800);
    expect(await place()).toBe(scrolledTo);
  });

  test('going back twice in a row opens the page it ends on at its own place', async ({ page }) => {
    const listEnd = await scrollMax(page);
    await page.getByRole('button', { name: 'Menu', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Instellingen', exact: true }).click();
    await expect(page).toHaveURL(/\/instellingen$/);
    await page.waitForLoadState('networkidle');
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    const left = await page.evaluate(() => window.scrollY);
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
    await expect(page).toHaveURL(/\/kanalen$/);
    await expect(page.getByRole('link', { name: channelName(0) })).toBeVisible();
    await page.waitForTimeout(800);
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
  });

  test('"Toon meer" in the team moves focus to the first new channel', async ({ page }) => {
    const rows = group(page, 'Digitale Overheid').locator(':scope > nldd-list-item');
    await expect(rows).toHaveCount(101);
    // The button stays for the next hundred, and NLDD puts focus back on a row that was clicked.
    await rows.last().click();
    await expect(rows).toHaveCount(201);
    await expect(rows.nth(100).getByRole('link', { name: channelName(100) })).toBeVisible();
    await expect.poll(() => hasFocus(rows.nth(100))).toBe(true);
    expect(await hasFocus(rows.last())).toBe(false);

    await rows.last().click();
    await expect(rows).toHaveCount(250);
    await expect.poll(() => hasFocus(rows.nth(200))).toBe(true);
  });

  test('"Toon meer" under the matches moves focus to the first new one', async ({ page }) => {
    await page.locator('nldd-search-field').locator('input').fill('kanaal');
    const rows = page.locator('nldd-list:not([type="tree"]) > nldd-list-item');
    await expect(rows).toHaveCount(100);
    await page.getByRole('button', { name: 'Toon meer' }).click();
    await expect(rows).toHaveCount(200);
    await expect.poll(() => hasFocus(rows.nth(100))).toBe(true);
  });
});
