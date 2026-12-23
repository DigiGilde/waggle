/**
 * E2E for the search page (`/zoeken`). Mattermost is stubbed at the network
 * boundary, same convention as kanalen.spec.ts.
 */
import type { Locator, Page } from '@playwright/test';

import type {
  ChannelHeader,
  ChannelPostsResponse,
  SearchRequest,
  SearchResponse,
  ThreadMessage,
} from '../../src/types/api';
import { login } from './fixtures/login';
import { menu } from './fixtures/page';
import { expect, test } from './fixtures/stack';

const WORD = 'notaris';
/** The pause in the typing after which the page searches by itself. */
const AUTO_SEARCH_MS = 600;
const LONG_NAME = 'Interbestuurlijke-samenwerkingsovereenkomsten-en-verantwoordingsrapportages';
const LONG_WORD = 'Rijksvastgoedbedrijfsvoeringsverantwoordingsdocumentatieoverzichtsbijlage'.repeat(2);

/** A Mattermost id: `bericht` in the address takes nothing else. */
function mid(name: string): string {
  return name.padEnd(26, '0');
}

const RIJK_POST = mid('rijk');
const GEMEENTE_POST = mid('gemeente');

const currentUser = { user_id: 'me', username: 'me', display_name: 'Ik', avatar_version: 0, mine: false };

const algemeen: ChannelHeader = {
  channel_id: 'ch-1',
  channel_type: 'O',
  display_name: 'algemeen',
  participant_ids: [],
  team_id: 't1',
  team_name: 'rijk',
  team_display_name: 'Digitale Overheid',
  archived: false,
};

const bestuur: ChannelHeader = {
  channel_id: 'ch-9',
  channel_type: 'O',
  display_name: LONG_NAME,
  participant_ids: [],
  team_id: 't9',
  team_name: 'utrecht',
  team_display_name: 'Gemeente Utrecht',
  archived: false,
};

function message(id: string, minutesAgo: number, overrides: Partial<ThreadMessage> = {}): ThreadMessage {
  return {
    post_id: id,
    message: `bericht ${id}`,
    author_id: 'u1',
    author_username: 'noor',
    author_display_name: 'Noor Bakker',
    author_avatar_version: 0,
    posted_at: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
    is_root: true,
    is_saved: false,
    root_id: '',
    attachments: [],
    reactions: [],
    reply_count: 0,
    ...overrides,
  };
}

const fromRijk = message(RIJK_POST, 10, {
  message: 'De notaris belt morgen terug.',
  is_root: false,
  root_id: mid('draad'),
});
const fromGemeente = message(GEMEENTE_POST, 5, { message: `De notaris stuurt ${LONG_WORD} na.` });

function answer(more: Partial<SearchResponse> = {}): SearchResponse {
  return {
    hits: [],
    channels: {},
    older_cursor: null,
    search_unavailable: false,
    skipped_rest_of_day: false,
    current_user: currentUser,
    ...more,
  };
}

const ANSWERS: Record<string, SearchResponse> = {
  a1: answer({
    hits: [{
      channel_id: 'ch-1',
      message: fromRijk,
      card: { id: '6f1b1c1e-0000-4000-8000-000000000001', track: 'todo', completed: false },
    }],
    channels: { 'ch-1': algemeen },
  }),
  a2: answer({
    hits: [{ channel_id: 'ch-9', message: fromGemeente, card: null }],
    channels: { 'ch-9': bestuur },
  }),
};

function account(id: string, label: string) {
  return {
    id,
    provider: 'mattermost',
    label,
    base_url: `https://${id}.mm.example.com`,
    connected: true,
    status: 'ok',
    status_detail: null,
    username: 'sam',
    last_verified_at: new Date().toISOString(),
  };
}

const target = {
  kind: 'channel',
  channel_type: 'O',
  username: null,
  mm_user_id: null,
  avatar_version: 0,
  last_post_at: 0,
  last_viewed_at: 0,
  muted: false,
};

/** Two connected servers. Returns the body of every search request, in order. */
async function stubMattermost(page: Page): Promise<SearchRequest[]> {
  await page.route('**/api/accounts', (route) => route.fulfill({
    json: { accounts: [account('a1', 'Rijksoverheid'), account('a2', 'Gemeente')] },
  }));
  await page.route('**/api/mm/unread?*', (route) => route.fulfill({ json: { items: [] } }));
  await page.route('**/api/mm/targets**', (route) => {
    const accountId = new URL(route.request().url()).searchParams.get('account_id');
    const items = accountId === 'a1'
      ? [{ ...target, channel_id: 'ch-1', display_name: 'algemeen', team_id: 't1', team_display_name: 'Digitale Overheid' }]
      : [{ ...target, channel_id: 'ch-9', display_name: LONG_NAME, team_id: 't9', team_display_name: 'Gemeente Utrecht' }];
    return route.fulfill({ json: { items } });
  });
  const bodies: SearchRequest[] = [];
  await page.route('**/api/mm/search', (route) => {
    const body = route.request().postDataJSON() as SearchRequest;
    bodies.push(body);
    return route.fulfill({ json: ANSWERS[body.account_id] ?? answer() });
  });
  await page.route('**/api/mm/channels/ch-9/posts?*', (route) => {
    const json: ChannelPostsResponse = {
      channel: bestuur,
      messages: [message(mid('vorige'), 15), fromGemeente],
      has_earlier: false,
      has_later: false,
      anchor_post_id: new URL(route.request().url()).searchParams.get('around_id'),
      collapsed_threads: true,
      current_user: currentUser,
    };
    return route.fulfill({ json });
  });
  return bodies;
}

function field(page: Page): Locator {
  return page.locator('nldd-search-field').locator('input');
}

function hits(page: Page): Locator {
  return page.getByTestId('search-hit');
}

function hit(page: Page, postId: string): Locator {
  return hits(page).filter({ has: page.locator(`li[data-post-id="${postId}"]`) });
}

function atGemeentePost(): RegExp {
  return new RegExp(`/kanalen/a2/ch-9\\?bericht=${GEMEENTE_POST}$`);
}

async function search(page: Page, words: string): Promise<void> {
  await field(page).fill(words);
  await field(page).press('Enter');
}

test('typing lists channels by name without asking Mattermost, and a name opens its channel', async ({ page }) => {
  const bodies = await stubMattermost(page);
  await login(page);
  await page.goto('/zoeken');
  await expect(page.getByRole('heading', { level: 1, name: 'Zoeken' })).toBeVisible();
  await expect(page.getByTestId('search-hint')).toContainText('alle kanalen en gesprekken waar je lid van bent');
  await expect(field(page)).toBeFocused();

  await field(page).fill('a');
  await expect(page.getByTestId('name-matches')).toHaveCount(0);

  // Two characters match a name, and are too few to search messages on.
  await field(page).fill('al');
  const match = page.getByTestId('name-matches').getByRole('link', { name: /algemeen/ });
  await expect(match).toBeVisible();
  await expect(page.getByTestId('name-matches-status')).toHaveText('1 kanaal of gesprek');
  await page.waitForTimeout(AUTO_SEARCH_MS + 300);
  await expect(page.getByTestId('search-results')).toHaveCount(0);
  expect(bodies).toHaveLength(0);

  await match.click();
  await expect(page).toHaveURL(/\/kanalen\/a1\/ch-1$/);
  expect(bodies).toHaveLength(0);
});

test('Enter searches every server and shows the hits in one list, newest first', async ({ page }) => {
  const bodies = await stubMattermost(page);
  await login(page);
  await page.goto('/zoeken');

  await search(page, `  ${WORD}  `);
  await expect(hits(page)).toHaveCount(2);
  await expect(page.getByRole('heading', { level: 2, name: 'Berichten' })).toBeVisible();
  await expect(page.getByTestId('search-hint')).toHaveCount(0);

  const order = await hits(page).locator('li[data-post-id]').evaluateAll(
    (items) => items.map((li) => li.getAttribute('data-post-id')),
  );
  expect(order).toEqual([GEMEENTE_POST, RIJK_POST]);

  // Two servers are connected, so each hit says which one it is from.
  await expect(hit(page, GEMEENTE_POST)).toContainText(LONG_NAME);
  await expect(hit(page, GEMEENTE_POST)).toContainText('Gemeente Utrecht, Gemeente');
  await expect(hit(page, RIJK_POST)).toContainText('Digitale Overheid, Rijksoverheid');
  await expect(hit(page, RIJK_POST).getByText('Antwoord in een draadje', { exact: true })).toBeVisible();
  await expect(hit(page, RIJK_POST).getByText('Op je takenlijst', { exact: true })).toBeVisible();
  await expect(hit(page, GEMEENTE_POST).locator('nldd-tag')).toHaveCount(0);

  await expect(page.getByTestId('search-count')).toHaveText('2 treffers');
  await expect(page.getByTestId('search-end')).toHaveText('Dit zijn alle treffers.');

  expect(bodies.map((b) => [b.account_id, b.terms]).sort()).toEqual([
    ['a1', WORD],
    ['a2', WORD],
  ]);
});

test('a pause in the typing searches by itself, and no hits says how Mattermost matches', async ({ page }) => {
  const bodies = await stubMattermost(page);
  // Registered later, so it wins from the stub above.
  await page.route('**/api/mm/search', (route) => {
    bodies.push(route.request().postDataJSON() as SearchRequest);
    return route.fulfill({ json: answer() });
  });
  await login(page);
  await page.goto('/zoeken');
  // Nothing to press: the field has no search button.
  await expect(page.locator('nldd-search-field').getByRole('button', { name: /zoek/i })).toHaveCount(0);

  await field(page).pressSequentially('notarissen', { delay: 20 });

  await expect(page.getByTestId('search-no-hits')).toBeVisible();
  await expect(page.getByText('Geen berichten gevonden', { exact: true })).toBeVisible();
  await expect(page.getByText(/Met notar\* vind je elk woord dat zo begint\./)).toBeVisible();
  await expect(page.getByTestId('search-count')).toHaveText('Geen treffers');
  // Once per server, for the whole word and not for every key.
  expect(bodies.map((b) => b.terms)).toEqual(['notarissen', 'notarissen']);

  // Enter out of habit asks nothing again: the answer is on screen.
  await field(page).press('Enter');
  await page.waitForTimeout(AUTO_SEARCH_MS + 300);
  expect(bodies).toHaveLength(2);

  // Emptying the field takes the results along, without a request.
  await field(page).fill('');
  await expect(page.getByTestId('search-hint')).toBeVisible();
  expect(bodies).toHaveLength(2);
});

test('a word of two characters waits for Enter, and the page says so after a pause', async ({ page }) => {
  const bodies = await stubMattermost(page);
  await login(page);
  await page.goto('/zoeken');
  const line = page.getByTestId('search-short-words');
  await expect(line).toHaveText('');

  await field(page).pressSequentially('HR', { delay: 20 });
  await expect(line).toHaveText('Op een woord van één of twee tekens zoek je met Enter.');
  await expect(line).toBeInViewport();
  expect(bodies).toHaveLength(0);

  await field(page).press('Enter');
  await expect(hits(page)).toHaveCount(2);
  await expect(line).toHaveText('');
  expect(bodies.map((b) => b.terms)).toEqual(['HR', 'HR']);
});

test('a search by itself that takes the hits away brings focus back to the field', async ({ page }) => {
  await stubMattermost(page);
  await login(page);
  await page.goto('/zoeken');
  await search(page, WORD);
  await expect(hits(page)).toHaveCount(2);

  await field(page).pressSequentially('sen', { delay: 20 });
  await field(page).press('ArrowDown');
  await expect(page.locator('li[data-testid="search-hit"]').nth(0)).toBeFocused();

  await expect(field(page)).toBeFocused();
  await expect(field(page)).toHaveValue(`${WORD}sen`);
  await expect(hits(page)).toHaveCount(2);
});

test('"Toon in kanaal" opens the channel at the message, and back shows the results without asking again', async ({ page }) => {
  const bodies = await stubMattermost(page);
  await login(page);
  await page.goto('/zoeken');
  await page.evaluate(() => { (window as unknown as { kept: boolean }).kept = true; });

  await search(page, WORD);
  await expect(hits(page)).toHaveCount(2);

  // The action bar shows on hover.
  await hit(page, GEMEENTE_POST).locator('li[data-post-id]').hover();
  const open = hit(page, GEMEENTE_POST).getByTestId('search-hit-open');
  await expect(open.getByRole('link')).toHaveAttribute(
    'href',
    `/kanalen/a2/ch-9?bericht=${GEMEENTE_POST}`,
  );
  await open.click();

  await expect(page).toHaveURL(atGemeentePost());
  await expect(page.locator(`li[data-post-id="${GEMEENTE_POST}"]`)).toHaveAttribute('aria-current', 'true');
  expect(await page.evaluate(() => (window as unknown as { kept?: boolean }).kept)).toBe(true);

  const asked = bodies.length;
  await page.goBack();
  await expect(page).toHaveURL(/\/zoeken$/);
  await expect(hits(page)).toHaveCount(2);
  await expect(field(page)).toHaveValue(WORD);
  await expect(page.getByTestId('search-end')).toBeVisible();
  expect(bodies).toHaveLength(asked);
});

test('a hit in an archived channel says so, and its channel opens to be read only', async ({ page }) => {
  await stubMattermost(page);
  const archief: ChannelHeader = { ...bestuur, display_name: 'oud project', archived: true };
  const found = message(GEMEENTE_POST, 5, {
    message: 'De notaris heeft getekend.',
    reactions: [{ emoji: 'tada', count: 1, mine: false, reactors: [] }],
  });
  await page.route('**/api/mm/search', (route) => {
    const body = route.request().postDataJSON() as SearchRequest;
    const json = body.account_id === 'a2'
      ? answer({ hits: [{ channel_id: 'ch-9', message: found, card: null }], channels: { 'ch-9': archief } })
      : answer();
    return route.fulfill({ json });
  });
  await page.route('**/api/mm/channels/ch-9/posts?*', (route) => {
    const json: ChannelPostsResponse = {
      channel: archief,
      messages: [message(mid('vorige'), 15), found],
      has_earlier: false,
      has_later: false,
      anchor_post_id: GEMEENTE_POST,
      collapsed_threads: true,
      current_user: currentUser,
    };
    return route.fulfill({ json });
  });
  const reactionWrites: string[] = [];
  page.on('request', (r) => {
    if (r.url().includes('/api/mm/reactions')) reactionWrites.push(`${r.method()} ${r.url()}`);
  });
  await login(page);
  await page.goto('/zoeken');
  await search(page, WORD);

  const row = hit(page, GEMEENTE_POST);
  await expect(row.getByText('Gearchiveerd', { exact: true })).toBeVisible();
  await row.locator('li[data-post-id]').hover();
  await expect(row.getByTestId('search-hit-open')).toBeVisible();
  await expect(row.getByTestId('message-action-react')).toHaveCount(0);
  await row.getByTestId('search-hit-open').click();

  await expect(page).toHaveURL(atGemeentePost());
  await expect(page.getByRole('heading', { level: 1, name: 'oud project' })).toBeVisible();
  await expect(page.locator('nldd-title').getByText('Gemeente Utrecht, Gemeente, gearchiveerd', { exact: true })).toBeVisible();
  await expect(page.getByTestId('channel-archived').getByText('Dit kanaal is gearchiveerd')).toBeVisible();
  await expect(page.getByTestId('channel-compose')).toHaveCount(0);
  await expect(page.getByTestId('message-action-reply')).toHaveCount(0);
  await expect(page.getByTestId('message-action-react')).toHaveCount(0);
  await expect(page.getByTestId('message-action-more')).toHaveCount(2);

  // The reaction that is there stays to be read, and a click on it writes nothing.
  const reaction = page.getByRole('button', { name: 'tada 1' });
  await expect(reaction).toHaveAttribute('aria-disabled', 'true');
  // Forced: Playwright waits for an aria-disabled button to become enabled.
  await reaction.click({ force: true });
  await expect(reaction).toHaveAttribute('aria-pressed', 'false');
  expect(reactionWrites).toEqual([]);
});

test('a filter from the sheet goes in the request body, and its token takes it out again', async ({ page }) => {
  const bodies = await stubMattermost(page);
  await login(page);
  await page.goto('/zoeken');
  await search(page, WORD);
  await expect(hits(page)).toHaveCount(2);
  expect(bodies).toHaveLength(2);
  expect(bodies.every((b) => b.only_mine === false)).toBe(true);

  await page.getByTestId('search-filters-open').click();
  const sheet = page.locator('nldd-sheet');
  // The label, not the switch: the field's own click handler toggles it.
  await sheet.getByText('Alleen mijn berichten', { exact: true }).click();
  await expect(sheet.getByRole('switch', { name: 'Alleen mijn berichten' })).toBeChecked();
  await sheet.getByRole('button', { name: 'Toepassen' }).click();

  await expect.poll(() => bodies.length).toBe(4);
  expect(bodies.slice(2).map((b) => [b.terms, b.only_mine])).toEqual([
    [WORD, true],
    [WORD, true],
  ]);
  const tokens = page.locator('nldd-token');
  await expect(tokens).toHaveCount(1);
  await expect(tokens.getByText('Alleen mijn berichten', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Filters, 1 actief' })).toBeVisible();
  await expect(hits(page)).toHaveCount(2);

  await tokens.getByRole('button').click();
  await expect(tokens).toHaveCount(0);
  await expect.poll(() => bodies.length).toBe(6);
  expect(bodies.slice(4).every((b) => b.terms === WORD && b.only_mine === false)).toBe(true);
  await expect(page.getByRole('button', { name: 'Filters', exact: true })).toBeVisible();
});

test('the search words travel in a request body only: no address and no storage holds them', async ({ page }) => {
  const secret = 'kwartaalcijfersgeheim';
  const typed = `${secret} "één zin" -weg begin*`;
  const urls: string[] = [];
  page.on('request', (r) => urls.push(r.url()));
  const bodies = await stubMattermost(page);
  await login(page);
  await page.goto('/zoeken');

  await search(page, typed);
  await expect(hits(page)).toHaveCount(2);
  // The check below can only reassure if the words did go out.
  expect(bodies.map((b) => b.terms)).toEqual([typed, typed]);

  await hit(page, GEMEENTE_POST).locator('li[data-post-id]').hover();
  await hit(page, GEMEENTE_POST).getByTestId('search-hit-open').click();
  await expect(page).toHaveURL(atGemeentePost());
  await page.goBack();
  await expect(field(page)).toHaveValue(typed);

  const holds = (text: string): boolean => {
    let decoded = text;
    try {
      decoded = decodeURIComponent(text);
    } catch {
      // Not URL-encoded: search it as it is.
    }
    return `${text} ${decoded}`.toLowerCase().includes(secret);
  };
  expect(holds(`https://example.com/?q=${encodeURIComponent(typed)}`)).toBe(true);
  expect(urls.length).toBeGreaterThan(5);
  expect(urls.filter(holds)).toEqual([]);
  expect(holds(page.url())).toBe(false);
  const stored = await page.evaluate(
    () => JSON.stringify([{ ...localStorage }, { ...sessionStorage }, document.title]),
  );
  expect(holds(stored)).toBe(false);
});

test('g then z opens the search page with the cursor in the field, and "/" returns to it', async ({ page }) => {
  await stubMattermost(page);
  await login(page);
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: 'Postvak' })).toBeVisible();

  await page.keyboard.press('g');
  await page.keyboard.press('z');
  await expect(page).toHaveURL(/\/zoeken$/);
  await expect(field(page)).toBeFocused();

  await field(page).evaluate((el) => (el as HTMLElement).blur());
  await expect(field(page)).not.toBeFocused();
  await page.keyboard.press('/');
  await expect(field(page)).toBeFocused();
  await expect(field(page)).toHaveValue('');
});

test('the arrow keys go from the search field into the results and between hits', async ({ page }) => {
  await stubMattermost(page);
  await login(page);
  await page.goto('/zoeken');
  await search(page, WORD);
  await expect(hits(page)).toHaveCount(2);
  await expect(page.getByTestId('name-matches')).toHaveCount(0);

  const first = page.locator('li[data-testid="search-hit"]').nth(0);
  const second = page.locator('li[data-testid="search-hit"]').nth(1);
  await field(page).press('ArrowDown');
  await expect(first).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(second).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(first).toBeFocused();

  // A name match sits above the hits, so it comes first.
  await field(page).fill('al');
  const match = page.getByTestId('name-matches').getByRole('link', { name: /algemeen/ });
  await expect(match).toBeVisible();
  await expect(hits(page)).toHaveCount(2);
  await field(page).press('ArrowDown');
  await expect(match).toBeFocused();
});

function isoDay(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

test('a named period goes out as its days, and one day takes a single pick', async ({ page }) => {
  const bodies = await stubMattermost(page);
  await login(page);
  await page.goto('/zoeken');
  await search(page, WORD);
  await expect(hits(page)).toHaveCount(2);

  const sheet = page.locator('nldd-sheet');
  const period = sheet.getByRole('combobox', { name: 'Periode' });
  await page.getByTestId('search-filters-open').click();
  await expect(period).toHaveValue('');
  await expect(sheet.locator('nldd-date-field')).toHaveCount(0);
  await period.selectOption({ label: 'Vorige maand' });
  await expect(sheet.locator('nldd-date-field')).toHaveCount(0);
  await sheet.getByRole('button', { name: 'Toepassen' }).click();

  await expect.poll(() => bodies.length).toBe(4);
  const now = new Date();
  const lastMonth = {
    date_from: isoDay(new Date(now.getFullYear(), now.getMonth() - 1, 1)),
    date_to: isoDay(new Date(now.getFullYear(), now.getMonth(), 0)),
  };
  expect(bodies.slice(2).map((b) => ({ date_from: b.date_from, date_to: b.date_to }))).toEqual([
    lastMonth,
    lastMonth,
  ]);
  await expect(page.locator('nldd-token').getByText('Vorige maand', { exact: true })).toBeVisible();

  // One day: one date field with one date in it, sent as both ends.
  await page.getByTestId('search-filters-open').click();
  await expect(period).toHaveValue('last-month');
  await period.selectOption({ label: 'Eén dag' });
  const day = sheet.locator('nldd-date-field');
  await expect(day).toHaveCount(1);
  await expect(day).not.toHaveAttribute('range');
  await day.locator('input').first().fill('15-01-2026');
  await day.locator('input').first().press('Tab');
  await sheet.getByRole('button', { name: 'Toepassen' }).click();

  await expect.poll(() => bodies.length).toBe(6);
  expect(bodies.slice(4).map((b) => [b.date_from, b.date_to])).toEqual([
    ['2026-01-15', '2026-01-15'],
    ['2026-01-15', '2026-01-15'],
  ]);
  await expect(page.locator('nldd-token')).toHaveCount(1);
  await expect(page.locator('nldd-token')).toContainText(/Op 15 jan/);
});

test('"Van" takes a person who is only found on the server, with Enter', async ({ page }) => {
  const bodies = await stubMattermost(page);
  // Slow enough that the field is waiting when the option arrives.
  await page.route('**/api/mm/people', async (route) => {
    const body = route.request().postDataJSON() as { account_id: string };
    await new Promise((resolve) => setTimeout(resolve, 300));
    const items = body.account_id === 'a1'
      ? [{ ...target, kind: 'person', channel_id: '', channel_type: 'D', display_name: 'Aart Noordam', username: 'aart', mm_user_id: 'u-aart', team_id: null, team_display_name: null }]
      : [];
    return route.fulfill({ json: { items } });
  });
  await login(page);
  await page.goto('/zoeken');
  await page.getByTestId('search-filters-open').click();

  const sheet = page.locator('nldd-sheet');
  const from = sheet.getByRole('combobox', { name: 'Van', exact: true });
  await from.pressSequentially('aart', { delay: 20 });
  await expect(sheet.getByRole('option', { name: /Aart Noordam/ })).toBeVisible();
  await from.press('Enter');
  await expect(sheet.locator('nldd-token')).toContainText('Aart Noordam');

  await sheet.getByRole('button', { name: 'Toepassen' }).click();
  await expect.poll(() => bodies.length).toBe(1);
  expect(bodies.map((b) => [b.account_id, b.from_user_ids])).toEqual([['a1', ['u-aart']]]);
});

test('"Zoek in dit kanaal" on a channel page starts a search within that channel', async ({ page }) => {
  const bodies = await stubMattermost(page);
  await login(page);
  await page.goto('/zoeken');
  await search(page, WORD);
  await expect(hits(page)).toHaveCount(2);

  await page.goto('/kanalen/a2/ch-9');
  await expect(page.getByRole('heading', { level: 1, name: LONG_NAME })).toBeVisible();
  await page.getByRole('button', { name: 'Zoek in dit kanaal' }).click();

  await expect(page).toHaveURL(/\/zoeken$/);
  await expect(field(page)).toBeFocused();
  await expect(field(page)).toHaveValue('');
  // The sheet's "In" field draws a token of its own for the same channel.
  const tokens = page.getByTestId('search-filter-tokens').locator('nldd-token');
  await expect(tokens).toHaveCount(1);
  await expect(tokens).toContainText(`In ${LONG_NAME}`);
  await expect(page.getByTestId('search-results')).toHaveCount(0);
  await expect(page.getByTestId('search-hint')).toContainText('Je zoekt binnen de filters hierboven.');

  const asked = bodies.length;
  await search(page, WORD);
  await expect(hits(page)).toHaveCount(1);
  // Only the server that channel is on, and only that channel.
  expect(bodies.slice(asked).map((b) => [b.account_id, b.channel_ids])).toEqual([['a2', ['ch-9']]]);
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('the menu leads to the page, and the results fit the screen', async ({ page }) => {
    await stubMattermost(page);
    await login(page);
    await page.goto('/');

    await page.getByRole('button', { name: 'Menu tonen' }).tap();
    await menu(page).getByRole('link', { name: 'Zoeken' }).tap();
    await expect(menu(page)).toHaveCount(0);
    await expect(page).toHaveURL(/\/zoeken$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Zoeken' })).toBeVisible();
    // The keyboard would cover the results.
    await expect(field(page)).not.toBeFocused();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    // The placeholder is the first thing read here: it has to fit its field.
    const hint = await field(page).evaluate((input: HTMLInputElement) => {
      const style = getComputedStyle(input);
      const probe = document.body.appendChild(document.createElement('span'));
      probe.style.cssText = 'position:absolute;visibility:hidden;white-space:nowrap';
      probe.style.font = style.font;
      probe.style.letterSpacing = style.letterSpacing;
      probe.textContent = input.placeholder;
      const needed = probe.getBoundingClientRect().width;
      probe.remove();
      const room = input.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      return { text: input.placeholder, needed, room };
    });
    expect(hint.text).toBe('Zoek in je berichten');
    expect(hint.room).toBeGreaterThanOrEqual(hint.needed);

    await search(page, WORD);
    await expect(hits(page)).toHaveCount(2);
    await expect(hit(page, GEMEENTE_POST)).toContainText(LONG_WORD);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

    // No hover on a phone: the action is in the flow under the message.
    const open = hit(page, GEMEENTE_POST).getByTestId('search-hit-open');
    await expect(open).toBeVisible();
    await open.tap();
    await expect(page).toHaveURL(atGemeentePost());
  });

  test('the filter sheet and its tokens fit the screen too', async ({ page }) => {
    const bodies = await stubMattermost(page);
    await login(page);
    await page.goto('/zoeken');
    await search(page, WORD);
    await expect(hits(page)).toHaveCount(2);

    await page.getByTestId('search-filters-open').tap();
    const sheet = page.locator('nldd-sheet');
    await sheet.getByText('Alleen mijn berichten', { exact: true }).tap();
    await sheet.getByRole('button', { name: 'Toepassen' }).tap();

    await expect(page.locator('nldd-token')).toHaveCount(1);
    await expect.poll(() => bodies.length).toBe(4);
    await expect(hits(page)).toHaveCount(2);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  });
});
