/**
 * E2E for the search page (`/zoeken`). Mattermost is stubbed at the network
 * boundary, same convention as kanalen.spec.ts.
 */
import type { Locator, Page } from '@playwright/test';

import type {
  Card,
  ChannelHeader,
  ChannelPostsResponse,
  Draft,
  NewMessageDraft,
  ScheduledPost,
  SearchRequest,
  SearchResponse,
  ThreadMessage,
} from '../../src/types/api';
import { ensureCardContentStub } from './fixtures/cardContent';
import { login } from './fixtures/login';
import { mainPage, menu, messagePage, scroller, scrollTop } from './fixtures/page';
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
    also_found: [],
    current_user: currentUser,
    ...more,
  };
}

const ANSWERS: Record<string, SearchResponse> = {
  a1: answer({
    hits: [{
      channel_id: 'ch-1',
      message: fromRijk,
      exact: true,
      card: { id: '6f1b1c1e-0000-4000-8000-000000000001', track: 'todo', completed: false },
    }],
    channels: { 'ch-1': algemeen },
  }),
  a2: answer({
    hits: [{ channel_id: 'ch-9', message: fromGemeente, exact: true, card: null }],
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

function ago(minutes: number): string {
  return new Date(Date.now() - minutes * 60_000).toISOString();
}

function notedCard(id: string, notes: string, minutesAgo: number): Card {
  return {
    id,
    account_id: 'a1',
    source: 'mattermost',
    source_id: id,
    track: 'todo',
    position: 100,
    started_at: null,
    completed_at: null,
    bubble_up_at: null,
    is_bubbled: false,
    viewed_at: ago(minutesAgo),
    cleanup_status: 'not_applicable',
    cleanup_attempts: 0,
    cleanup_last_error: null,
    cleanup_last_attempt_at: null,
    cleanup_scheduled_at: null,
    source_data: {
      post_id: id,
      channel_id: 'ch-1',
      // The name in the channel's link, which is not the one shown.
      channel_name: 'town-square',
      permalink: `https://a1.mm.example.com/rijk/pl/${id}`,
      thread_root_id: null,
    },
    notes,
    created_at: ago(minutesAgo),
    updated_at: ago(minutesAgo),
  };
}

const NOTE_ID = '6f1b1c1e-0000-4000-8000-0000000000a1';

function uuid(n: number): string {
  return `6f1b1c1e-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

/** A note, a concept and a failed post, changed in that order. */
async function stubOwnContent(page: Page, { othersAnswer = null as string | null } = {}): Promise<void> {
  const draft: Draft = {
    id: '6f1b1c1e-0000-4000-8000-0000000000b1',
    card_id: null,
    content: 'Beste notaris, hierbij het **concept**.',
    files: [],
    dm_display_name: 'Noor Bakker',
    updated_at: ago(2),
  };
  const failed: ScheduledPost = {
    id: '6f1b1c1e-0000-4000-8000-0000000000c1',
    card_id: null,
    content: `De notaris wil ${LONG_WORD} zien.`,
    files: [],
    channel_display_name: LONG_NAME,
    channel_type: 'O',
    state: 'failed',
    destination: 'thread',
    sequence: 0,
    scheduled_at: ago(4),
    created_at: ago(9),
    updated_at: ago(3),
    abort_on_thread_change: false,
    mark_card_done_on_send: false,
    cancellation_detail: null,
    cancellation_reason: null,
    last_attempt_at: null,
    last_error: null,
    sending_attempts: 1,
    sent_post_id: null,
  };
  const card = notedCard(NOTE_ID, 'Bel de\nnotaris', 1);
  await page.route('**/api/cards?has_notes=true', (route) => route.fulfill({
    json: { items: [card], total: 1, has_more: false },
  }));
  await page.route(`**/api/cards/${NOTE_ID}`, (route) => route.fulfill({ json: card }));
  const otherDrafts = Array.from({ length: 15 }, (_, i) => ({ ...draft, id: uuid(i), content: `Ander concept ${i}` }));
  await page.route('**/api/drafts', (route) => route.fulfill({ json: { items: [...otherDrafts, draft] } }));
  const opened: NewMessageDraft = {
    id: draft.id,
    account_id: 'a1',
    channel_id: null,
    channel_type: null,
    channel_display_name: null,
    team_display_name: null,
    dm_user_id: 'u1',
    dm_display_name: 'Noor Bakker',
    content: draft.content,
    files: [],
    updated_at: draft.updated_at,
  };
  await page.route(`**/api/new-message-draft/${draft.id}`, (route) => route.fulfill({ json: opened }));
  await page.route('**/api/scheduled-posts?state=all', (route) => route.fulfill({ json: { items: [failed] } }));
  // The overviews hold more, and the ones found stand below the fold.
  const others = Array.from({ length: 15 }, (_, i) => ({
    ...failed, id: uuid(i), card_id: othersAnswer, content: `Ander bericht ${i}`,
  }));
  await page.route('**/api/scheduled-posts?state=everything', (route) => route.fulfill({
    json: { items: [...others, { ...failed, scheduled_at: ago(9000) }] },
  }));
  const content = await ensureCardContentStub(page);
  content.set(NOTE_ID, { message: 'Wie belt er?', author_display_name: 'Ruud', channel_display_name: 'algemeen' });
}

/** The noted card's message, answered once the returned function runs. */
async function holdCardContent(page: Page, text: string): Promise<() => void> {
  const content = await ensureCardContentStub(page);
  content.set(NOTE_ID, { message: text, author_display_name: 'Ruud', channel_display_name: 'algemeen' });
  let release = (): void => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  // Registered after the stub, so it is asked first.
  await page.route('**/api/mm/cards/content', async (route) => {
    await held;
    await route.fallback();
  });
  return () => release();
}

/** The row in Uitgaande post that the page was opened at. */
function openedPost(page: Page): Locator {
  return mainPage(page).locator('[aria-current="true"]').filter({ hasText: 'De notaris wil' });
}

function ownRows(page: Page): Locator {
  return page.getByTestId('own-matches').locator('nldd-list-item');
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

test('typing finds notes, concepts and unsent posts in Waggle, before Mattermost is asked', async ({ page }) => {
  const bodies = await stubMattermost(page);
  await stubOwnContent(page);
  await login(page);
  await page.goto('/zoeken');
  await expect(page.getByTestId('search-hint')).toContainText(
    'Je notities, concepten en niet verzonden berichten in Waggle doen ook mee.',
  );

  // Two characters never go to Mattermost by themselves.
  await field(page).fill('no');
  await expect(ownRows(page)).toHaveCount(3);
  await expect(page.getByTestId('own-matches-status')).toHaveText('3 treffers in Waggle');
  expect(bodies).toHaveLength(0);

  // Stamped when the request leaves: the checks below take time of their own.
  const askedAt = page.waitForRequest('**/api/mm/search').then(() => Date.now());
  const typedAt = Date.now();
  await field(page).fill(WORD);
  await expect(page.getByRole('heading', { level: 2, name: 'In Waggle' })).toBeVisible();
  await expect(ownRows(page).nth(0)).toContainText('Bel de notaris');
  await expect(ownRows(page).nth(0)).toContainText('Notitie bij een bericht uit algemeen');
  await expect(ownRows(page).nth(0)).not.toContainText('town-square');
  await expect(ownRows(page).nth(1)).toContainText('Concept voor Noor Bakker');
  // As typed: the stars of Markdown are not drawn as bold.
  await expect(ownRows(page).nth(1)).toContainText('hierbij het **concept**.');
  await expect(ownRows(page).nth(2)).toContainText(`Mislukt voor ${LONG_NAME}`);
  expect((await askedAt) - typedAt).toBeGreaterThan(AUTO_SEARCH_MS - 100);

  // The group stays above the messages once those are in.
  await expect(hits(page)).toHaveCount(2);
  await expect(mainPage(page).getByRole('heading', { level: 2 })).toHaveText(['In Waggle', 'Berichten']);
});

test('Enter on a note opens its message, and Escape returns to the row', async ({ page }) => {
  await stubMattermost(page);
  await stubOwnContent(page);
  await login(page);
  await page.goto('/zoeken');
  await field(page).fill(WORD);
  await expect(hits(page)).toHaveCount(2);

  const row = ownRows(page).nth(0).getByRole('link');
  await field(page).press('ArrowDown');
  await expect(row).toBeFocused();
  await page.keyboard.press('Enter');

  await expect(page).toHaveURL(`/zoeken/${NOTE_ID}`);
  await expect(messagePage(page)).toContainText('Wie belt er?');
  await expect(page.getByRole('heading', { name: 'Mijn notities' })).toBeFocused();

  await page.keyboard.press('Escape');
  await expect(page).toHaveURL('/zoeken');
  await expect(row).toBeFocused();
  await expect(field(page)).toHaveValue(WORD);
});

test('a note that is saved as its message is left takes focus along to its new place', async ({ page }) => {
  await stubMattermost(page);
  await stubOwnContent(page);
  const other = '6f1b1c1e-0000-4000-8000-0000000000a2';
  const cards = [notedCard(other, 'notaris een', 1), notedCard(NOTE_ID, 'notaris twee', 5)];
  await page.route('**/api/cards?has_notes=true', (route) => route.fulfill({
    json: { items: cards, total: 2, has_more: false },
  }));
  await page.route(`**/api/cards/${NOTE_ID}`, (route) => route.fulfill({ json: cards[1] }));
  let release = (): void => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route(`**/api/cards/${NOTE_ID}/notes`, async (route) => {
    await held;
    const { notes } = route.request().postDataJSON() as { notes: string };
    cards[1] = notedCard(NOTE_ID, notes, 0);
    await route.fulfill({ json: cards[1] });
  });
  await login(page);
  await page.goto('/zoeken');
  await field(page).fill(WORD);
  const row = ownRows(page).filter({ hasText: 'notaris twee' }).getByRole('link');
  await expect(ownRows(page).last()).toContainText('notaris twee');

  await row.click();
  await page.getByRole('textbox', { name: 'Notities' }).click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.type(' erbij');
  await messagePage(page).getByRole('button', { name: 'Zoeken' }).click();
  await expect(page).toHaveURL('/zoeken');
  await expect(row).toBeFocused();

  release();
  await expect(ownRows(page).nth(0)).toContainText('notaris twee erbij');
  await expect(row).toBeFocused();
});

test('a concept opens in the composer, and Back returns to the search', async ({ page }) => {
  await stubMattermost(page);
  await stubOwnContent(page);
  await login(page);
  await page.goto('/zoeken');
  await field(page).fill(WORD);

  await ownRows(page).filter({ hasText: 'Concept voor' }).getByRole('link').click();
  const composer = page.getByTestId('compose-fields');
  await expect(composer).toContainText('Beste notaris, hierbij het concept.');
  await expect(page).toHaveURL('/concept-berichten');

  await page.keyboard.press('Escape');
  await expect(composer).toBeHidden();
  await page.goBack();
  await expect(page).toHaveURL('/zoeken');
  await expect(field(page)).toHaveValue(WORD);
});

test('a post that was not sent opens its overview at itself', async ({ page }) => {
  await stubMattermost(page);
  await stubOwnContent(page);
  await login(page);
  await page.goto('/zoeken');
  await field(page).fill(WORD);

  await ownRows(page).filter({ hasText: 'Mislukt voor' }).getByRole('link').click();
  await expect(page).toHaveURL(/\/uitgaande-post\/mislukt\?bericht=/);
  await expect(openedPost(page)).toBeInViewport({ ratio: 1 });
  await expect(openedPost(page)).toBeFocused();
  // From there on to its own buttons.
  await page.keyboard.press('Tab');
  await expect(openedPost(page).getByRole('button').first()).toBeFocused();
});

test('a post stays in view while the messages the rows above it answer arrive', async ({ page }) => {
  await stubMattermost(page);
  await stubOwnContent(page, { othersAnswer: NOTE_ID });
  await page.route('**/api/cards', (route) => route.fulfill({
    json: { items: [notedCard(NOTE_ID, '', 1)], total: 1, has_more: false },
  }));
  const release = await holdCardContent(page, 'Een vraag van twee regels. '.repeat(20));
  await login(page);
  await page.goto('/zoeken');
  await field(page).fill(WORD);
  await ownRows(page).filter({ hasText: 'Mislukt voor' }).getByRole('link').click();
  const post = openedPost(page);
  await expect(post).toBeInViewport({ ratio: 1 });
  const height = () => scroller(page).then((el) => el.evaluate((pane) => pane.scrollHeight));
  const before = await height();
  release();
  await expect.poll(height).toBeGreaterThan(before + 200);
  await expect(post).toBeInViewport({ ratio: 1 });

  // Reloaded, the page stays where the reader had scrolled to.
  await page.mouse.move(600, 400);
  await page.mouse.wheel(0, -100_000);
  await expect.poll(() => scrollTop(page)).toBe(0);
  await page.reload();
  await expect(post).toBeAttached();
  await expect.poll(height).toBeGreaterThan(before + 200);
  await expect(post).not.toBeInViewport();
});

test('a note opens its message at the note, also when the message arrives later', async ({ page }) => {
  await stubMattermost(page);
  await stubOwnContent(page);
  const release = await holdCardContent(page, Array.from({ length: 60 }, (_, i) => `Alinea ${i}.`).join('\n\n'));
  await login(page);
  await page.goto('/zoeken');
  await field(page).fill(WORD);
  await ownRows(page).nth(0).getByRole('link').click();

  const heading = page.getByRole('heading', { level: 2, name: 'Mijn notities' });
  await expect(heading).toBeFocused();
  release();
  await expect(page.getByText('Alinea 59.', { exact: true })).toBeAttached();
  await expect(heading).toBeInViewport();
  await expect(page.getByRole('textbox', { name: 'Notities' })).toBeInViewport();
  await expect(page.getByText('Alinea 0.', { exact: true })).not.toBeInViewport();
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

test.describe('other word forms', () => {
  const TYPED = 'vergadering';
  const typedPost = message(mid('getypt'), 10, { message: 'De vergadering is verplaatst naar zaal 3.' });
  const formPost = message(mid('vorm'), 5, {
    message: 'We plannen twee extra vergaderingen met de leverancier.',
  });

  /** One server holds the word as typed, the other a newer message with only a form of it. */
  async function stubForms(page: Page): Promise<SearchRequest[]> {
    await stubMattermost(page);
    const bodies: SearchRequest[] = [];
    // Registered later, so it wins from the stub above.
    await page.route('**/api/mm/search', (route) => {
      const body = route.request().postDataJSON() as SearchRequest;
      bodies.push(body);
      if (body.account_id === 'a1') {
        return route.fulfill({
          json: answer({
            hits: [{ channel_id: 'ch-1', message: typedPost, exact: true, card: null }],
            channels: { 'ch-1': algemeen },
          }),
        });
      }
      return route.fulfill({
        json: body.exact_words
          ? answer()
          : answer({
              hits: [{ channel_id: 'ch-9', message: formPost, exact: false, card: null }],
              channels: { 'ch-9': bestuur },
              also_found: ['vergaderingen'],
            }),
      });
    });
    return bodies;
  }

  function order(page: Page): Promise<(string | null)[]> {
    return hits(page).locator('li[data-post-id]').evaluateAll(
      (items) => items.map((li) => li.getAttribute('data-post-id')),
    );
  }

  test('a search names the other forms it found, and "Zoek precies wat ik typ" leaves them out', async ({ page }) => {
    const bodies = await stubForms(page);
    await login(page);
    await page.goto('/zoeken');
    await search(page, TYPED);

    await expect(hits(page)).toHaveCount(2);
    await expect(hit(page, typedPost.post_id)).toContainText('De vergadering is verplaatst');
    await expect(hit(page, formPost.post_id)).toContainText('twee extra vergaderingen');
    await expect(page.getByTestId('search-also-found')).toHaveText('Ook gevonden op: vergaderingen.');
    expect(bodies.map((b) => b.exact_words)).toEqual([false, false]);

    await page.getByTestId('search-filters-open').click();
    const sheet = page.locator('nldd-sheet');
    const exact = sheet.getByRole('switch', { name: 'Zoek precies wat ik typ' });
    // NLDD holds the help text twice: once to read, once hidden for the switch.
    await expect(sheet.getByRole('paragraph').filter({ hasText: 'Zonder andere woordvormen' })).toBeVisible();
    // Tied by element, not by id, which toHaveAccessibleDescription does not read.
    await expect
      .poll(() => exact.evaluate((el) => (el.ariaDescribedByElements ?? []).map((d) => d.textContent).join(' ')))
      .toBe('Zonder andere woordvormen, zoals meervoud en vervoegingen.');
    // The label, not the switch: the field's own click handler toggles it.
    await sheet.getByText('Zoek precies wat ik typ', { exact: true }).click();
    await expect(exact).toBeChecked();
    await sheet.getByRole('button', { name: 'Toepassen' }).click();

    await expect(hits(page)).toHaveCount(1);
    await expect(hit(page, typedPost.post_id)).toBeVisible();
    await expect(page.getByTestId('search-also-found')).toHaveCount(0);
    await expect(page.getByRole('switch', { name: 'Beste eerst' })).toHaveCount(0);
    await expect(page.locator('nldd-token').getByText('Precies wat ik typ', { exact: true })).toBeVisible();
    expect(bodies.slice(2).map((b) => [b.terms, b.exact_words])).toEqual([
      [TYPED, true],
      [TYPED, true],
    ]);
  });

  test('"Beste eerst" puts the message with the typed word first, without asking again', async ({ page }) => {
    const bodies = await stubForms(page);
    await login(page);
    await page.goto('/zoeken');
    await search(page, TYPED);
    await expect(hits(page)).toHaveCount(2);
    expect(await order(page)).toEqual([formPost.post_id, typedPost.post_id]);

    const best = page.getByRole('switch', { name: 'Beste eerst' });
    await expect(best).not.toBeChecked();
    await page.getByText('Beste eerst', { exact: true }).click();
    await expect(best).toBeChecked();
    await expect.poll(() => order(page)).toEqual([typedPost.post_id, formPost.post_id]);
    await expect(page.getByTestId('search-count')).toHaveText('2 treffers');
    expect(bodies).toHaveLength(2);

    // Another word: Enter asks nothing again for what is on screen.
    await search(page, 'vergaderen');
    await expect.poll(() => bodies.length).toBe(4);
    await expect.poll(() => order(page)).toEqual([formPost.post_id, typedPost.post_id]);
    await expect(best).not.toBeChecked();
  });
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

  test('what is found in Waggle fits the screen, and a note opens with a tap', async ({ page }) => {
    await stubMattermost(page);
    await stubOwnContent(page);
    await login(page);
    await page.goto('/zoeken');
    await field(page).fill(WORD);

    await expect(ownRows(page)).toHaveCount(3);
    await expect(ownRows(page).nth(2)).toContainText('Rijksvastgoedbedrijf');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    for (const row of await ownRows(page).all()) {
      const box = (await row.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(390);
    }

    await ownRows(page).nth(0).tap();
    await expect(page).toHaveURL(`/zoeken/${NOTE_ID}`);
    await expect(messagePage(page)).toContainText('Wie belt er?');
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
