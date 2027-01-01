import type { Page } from '@playwright/test';

import { expect, test } from './fixtures/stack';
import { findCardIdBySourceId, login } from './fixtures/login';
import { ensureCardContentStub } from './fixtures/cardContent';

/**
 * Seed `count` inbox cards in the "Nieuw" stage (no started_at/completed_at,
 * unviewed) so the Focus view's default-open "Nieuw" section actually
 * renders them, then resolve their DB ids so tests can address specific
 * cards instead of relying on DOM order or on nothing else having seeded
 * data first. `tag` keeps source_ids unique per test/run.
 *
 * Other tests in this file seed into the same "Nieuw" section on the same
 * worker-scoped database, so a fixed n*100 position scheme per call would
 * collide with theirs and make DOM order (the tie-break for equal
 * positions) unpredictable. The module-level counter below gives every
 * seeded batch its own non-overlapping range instead.
 */
let seedPositionBase = 1000;

async function seedNieuwCards(page: Page, tag: string, count: number): Promise<string[]> {
  const now = new Date().toISOString();
  const base = seedPositionBase;
  seedPositionBase += 1000;
  const mk = (n: number) => ({
    id: crypto.randomUUID(),
    source: 'mattermost',
    source_id: `e2e-shortcuts-${tag}-${n}`,
    track: 'todo',
    started_at: null,
    completed_at: null,
    position: base + n,
    bubble_up_at: null,
    viewed_at: null,
    source_data: {
      post_id: `e2e-shortcuts-post-${tag}-${n}`,
      channel_id: 'ch1',
      channel_name: 'tc',
      permalink: 'https://example.com/t/pl/p',
      thread_root_id: null,
    },
    notes: '',
    created_at: now,
    updated_at: now,
  });
  const bundle = {
    format_version: 1,
    exported_at: now,
    encrypted: false,
    data: {
      cards: Array.from({ length: count }, (_, i) => mk(i + 1)),
      settings: { sync_interval_seconds: 300, theme: 'system', open_links_in_desktop_app: false },
    },
  };
  const resp = await page.context().request.post('/api/me/import', {
    data: { mode: 'merge', bundle },
  });
  if (!resp.ok()) {
    throw new Error(`shortcuts seed import failed: ${resp.status()} ${await resp.text()}`);
  }
  const stub = await ensureCardContentStub(page);
  const ids: string[] = [];
  for (let i = 1; i <= count; i++) {
    stub.set(`e2e-shortcuts-${tag}-${i}`, {
      message: `shortcuts seed ${tag} ${i}`,
      author_display_name: 'IB',
      channel_display_name: 'tc',
      team_name: 't',
    });
    ids.push(await findCardIdBySourceId(page.request, `e2e-shortcuts-${tag}-${i}`));
  }
  return ids;
}

/**
 * Seed `count` inbox cards in the "Doe nu" stage (started_at set, not
 * completed, no bubble) so they land in a *sortable* section - "Nieuw" above
 * is not sortable, and Space-scroll / Alt+move only apply where dragging
 * does.
 *
 * "Doe nu" sorts by position desc, and the worker-scoped database is shared
 * with every other spec that seeds a started_at card (e.g.
 * focus-view.spec.ts), so a modest position would land these cards somewhere
 * in the middle of a section whose other members we don't control - an
 * Alt+ArrowDown could then swap with a foreign card instead of one of
 * ours. A high, file-unique base keeps this batch at the very top and
 * mutually adjacent regardless of what else is in the section.
 */
async function seedDoeNuCards(page: Page, tag: string, count: number): Promise<string[]> {
  const now = new Date().toISOString();
  // Stays well under both the position column's 2,000,000 cap and the
  // 1,000,000-spread threshold that triggers card_service.renumber_column_if_needed
  // (which would otherwise renumber every inbox card, other tests' included,
  // mid-test).
  const base = 500_000 + seedPositionBase;
  // Reserve a full count*100 range (plus headroom) so a later batch's range
  // never lands inside an earlier one still sitting in "Doe nu" - it would
  // break the "this batch is the top slice" assumption every test here relies on.
  seedPositionBase += count * 100 + 1000;
  const mk = (n: number) => ({
    id: crypto.randomUUID(),
    source: 'mattermost',
    source_id: `e2e-shortcuts-${tag}-${n}`,
    track: 'todo',
    started_at: now,
    completed_at: null,
    // Gap of 100 (the house convention - see "DnD: position renumbering" in
    // CLAUDE.md): computeReorderPosition's midpoint math needs room between
    // neighbours, or a move lands somewhere other than the visually adjacent
    // slot.
    position: base + n * 100,
    bubble_up_at: null,
    viewed_at: now,
    source_data: {
      post_id: `e2e-shortcuts-post-${tag}-${n}`,
      channel_id: 'ch1',
      channel_name: 'tc',
      permalink: 'https://example.com/t/pl/p',
      thread_root_id: null,
    },
    notes: '',
    created_at: now,
    updated_at: now,
  });
  const bundle = {
    format_version: 1,
    exported_at: now,
    encrypted: false,
    data: {
      cards: Array.from({ length: count }, (_, i) => mk(i + 1)),
      settings: { sync_interval_seconds: 300, theme: 'system', open_links_in_desktop_app: false },
    },
  };
  const resp = await page.context().request.post('/api/me/import', {
    data: { mode: 'merge', bundle },
  });
  if (!resp.ok()) {
    throw new Error(`shortcuts seed import failed: ${resp.status()} ${await resp.text()}`);
  }
  const stub = await ensureCardContentStub(page);
  const ids: string[] = [];
  for (let i = 1; i <= count; i++) {
    stub.set(`e2e-shortcuts-${tag}-${i}`, {
      message: `shortcuts seed ${tag} ${i}`,
      author_display_name: 'IB',
      channel_display_name: 'tc',
      team_name: 't',
    });
    ids.push(await findCardIdBySourceId(page.request, `e2e-shortcuts-${tag}-${i}`));
  }
  return ids;
}

// While "Berichten laden" shows, the list is inert and Chrome drops focus from its cards.
async function waitForCardContent(page: Page) {
  await expect(page.locator('nldd-activity-indicator[text="Berichten laden"]')).toHaveAttribute(
    'complete',
    '',
  );
}

/** DOM order of cards inside the "Doe nu" region, top to bottom. */
function doeNuCardIds(page: Page) {
  return page.locator('section[aria-label="Doe nu"] nldd-card[data-card-id]').evaluateAll(
    (els) => els.map((el) => el.getAttribute('data-card-id')),
  );
}

/**
 * Wait for the checkbox's optimistic PUT to settle (see settings.spec.ts):
 * PreferencesPanel shows "Opslaan..." in a role="status" region while pending.
 */
function settingsSaved(page: Page) {
  // Instellingen saves "last_seen_release" on its own, and that answer must not count.
  return page.waitForResponse(
    (r) => r.url().includes('/api/settings') && r.request().method() === 'PUT' && r.ok()
      && (r.request().postData() ?? '').includes('shortcuts_enabled'),
  );
}

function shortcutsCheckbox(page: Page) {
  // `label` is an unreflected Lit property (no matching attribute), but it
  // flows through as accessible-label -> aria-label on the shadow <input>
  // two levels down (nldd-checkbox-field > nldd-checkbox > input), so the
  // accessible-name role query resolves it directly.
  return page.getByRole('checkbox', { name: 'Sneltoetsen met lettertoetsen' });
}

test('g-chords navigate between screens', async ({ page }) => {
  await login(page);
  await page.goto('/nog-te-doen');
  await page.keyboard.press('g');
  await page.keyboard.press('l');
  await expect(page).toHaveURL(/\/leeslijst$/);
  await page.keyboard.press('g');
  await page.keyboard.press('t');
  await expect(page).toHaveURL(/\/nog-te-doen$/);
  await page.keyboard.press('g');
  await page.keyboard.press('p');
  await expect(page).toHaveURL(/\/$/);
});

test('j and k walk the card list', async ({ page }) => {
  await login(page);
  const [firstId, secondId] = await seedNieuwCards(page, `jk-${test.info().workerIndex}`, 2);
  await page.goto('/nog-te-doen');

  const first = page.locator(`nldd-card[data-card-id="${firstId}"]`);
  const second = page.locator(`nldd-card[data-card-id="${secondId}"]`);
  await expect(first).toBeVisible();
  await expect(second).toBeVisible();

  await first.focus();
  await expect(first).toBeFocused();
  await page.keyboard.press('j');
  await expect(second).toBeFocused();
  await page.keyboard.press('k');
  await expect(first).toBeFocused();
});

test('? lists the registry-driven shortcut overview', async ({ page }) => {
  await login(page);
  await page.goto('/nog-te-doen');
  await page.keyboard.press('?');

  // Modal.vue wraps <nldd-window>; house pattern is to address it directly
  // rather than getByRole('dialog') (see composer-link-formatting.spec.ts).
  const dialog = page.locator('nldd-window');
  await expect(dialog).toBeVisible();
  // Rows the old hardcoded dialog never had, now driven by the SHORTCUTS registry.
  await expect(dialog).toContainText('Naar leeslijst');
  await expect(dialog).toContainText('Openen in Mattermost');
  // Grab mode is gone; the move gesture is Alt+arrow.
  await expect(dialog).toContainText('Kaart omhoog verplaatsen');
  await expect(dialog).toContainText('Kaart omlaag verplaatsen');

  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
});

test('turning off letter shortcuts kills them but leaves arrow-key nav intact', async ({
  page,
}) => {
  await login(page);
  const tag = `toggle-${test.info().workerIndex}`;
  const [firstId, secondId] = await seedNieuwCards(page, tag, 2);

  // Positive control: with shortcuts on, 'c' really does open the composer.
  // Without this, the later "'c' does nothing" assertion could pass for the
  // wrong reason (e.g. a broken selector) and nobody would notice.
  await page.goto('/nog-te-doen');
  await page.keyboard.press('c');
  const composer = page.locator('nldd-window');
  await expect(composer).toContainText('Nieuw bericht');
  await page.keyboard.press('Escape');
  await expect(composer).toHaveCount(0);

  await page.goto('/instellingen');
  const checkbox = shortcutsCheckbox(page);
  await expect(checkbox).toBeChecked();
  const saved = settingsSaved(page);
  await checkbox.click();
  await saved;
  await expect(checkbox).not.toBeChecked();

  // From here on the worker-scoped backend (shared with every other spec in
  // this worker, e.g. focus-view.spec.ts's own '/' shortcut test) is left
  // with shortcuts_enabled=false until the finally block restores it. Any
  // assertion failure below must not skip that restore.
  try {
    // Arm before navigating: page.goto is a full reload, and the settings
    // GET it triggers can resolve before a waiter registered after goto
    // ever sees it (same race settingsSaved above guards against for the PUT).
    const settingsGet = page.waitForResponse(
      (r) => r.url().includes('/api/settings') && r.request().method() === 'GET' && r.ok(),
    );
    await page.goto('/nog-te-doen');
    await settingsGet;

    await page.keyboard.press('c');
    await expect(page.locator('nldd-window')).toHaveCount(0);

    await page.keyboard.press('g');
    await page.keyboard.press('l');
    await expect(page).toHaveURL(/\/nog-te-doen$/);

    const first = page.locator(`nldd-card[data-card-id="${firstId}"]`);
    const second = page.locator(`nldd-card[data-card-id="${secondId}"]`);
    await expect(first).toBeVisible();
    await first.focus();
    await page.keyboard.press('ArrowDown');
    await expect(second).toBeFocused();
    await page.keyboard.press('ArrowUp');
    await expect(first).toBeFocused();
  } finally {
    // Restore for other tests sharing this stack's database, even if an
    // assertion above threw.
    await page.goto('/instellingen');
    const restored = settingsSaved(page);
    await shortcutsCheckbox(page).click();
    await restored;
    await expect(shortcutsCheckbox(page)).toBeChecked();
  }
});

test('letter shortcuts that are off stay off across a reload, before the settings are in', async ({
  page,
}) => {
  await login(page);
  await page.goto('/nog-te-doen');
  // Off on the server and in this browser, as after an earlier visit to Instellingen.
  expect((await page.request.put('/api/settings', { data: { shortcuts_enabled: false } })).ok()).toBe(true);
  await page.evaluate(() => localStorage.setItem('waggle-shortcuts-enabled', '0'));

  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  try {
    await page.route('**/api/settings', async (route) => {
      if (route.request().method() === 'GET') await held;
      await route.continue();
    });
    await page.goto('/nog-te-doen');
    await expect(page.getByRole('heading', { level: 1, name: 'Nog te doen' })).toBeVisible();
    // The stored value, not only the composer: a window that opens late would pass a count of 0.
    expect(await page.evaluate(() => localStorage.getItem('waggle-shortcuts-enabled'))).toBe('0');
    await page.keyboard.press('c');

    const settingsGet = page.waitForResponse(
      (r) => r.url().includes('/api/settings') && r.request().method() === 'GET' && r.ok(),
    );
    release();
    await settingsGet;
    await expect(page.locator('nldd-window')).toHaveCount(0);
  } finally {
    release();
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await page.request.put('/api/settings', { data: { shortcuts_enabled: true } });
  }
});

test('letter shortcuts wait for the settings in a browser that has no stored choice', async ({ page }) => {
  await login(page);
  await page.evaluate(() => localStorage.removeItem('waggle-shortcuts-enabled'));

  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  try {
    await page.route('**/api/settings', async (route) => {
      if (route.request().method() === 'GET') await held;
      await route.continue();
    });
    await page.goto('/nog-te-doen');
    await expect(page.getByRole('heading', { level: 1, name: 'Nog te doen' })).toBeVisible();

    await page.keyboard.press('c');
    await expect(page.locator('nldd-window')).toHaveCount(0);

    await page.getByRole('button', { name: 'Menu', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Sneltoetsen' }).click();
    const waiting = page.getByText('zodra je instellingen geladen zijn');
    await expect(waiting).toBeVisible();

    release();
    await expect(waiting).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(page.locator('nldd-window')).toHaveCount(0);
    await page.keyboard.press('c');
    await expect(page.locator('nldd-window')).toHaveCount(1);
  } finally {
    release();
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  }
});

test('Space scrolls the page instead of grabbing a card, even in a sortable section', async ({
  page,
}) => {
  await login(page);
  const tag = `space-${test.info().workerIndex}`;
  // Enough cards that "Doe nu" overflows the viewport, so a real page-scroll
  // has somewhere to go.
  const seeded = await seedDoeNuCards(page, tag, 20);
  await page.goto('/nog-te-doen');

  await expect(page.locator('nldd-card[data-card-id]').first()).toBeVisible();
  await waitForCardContent(page);
  // "Doe nu" sorts by position desc and the worker-scoped DB may carry cards
  // from other tests too; this batch has the highest position of anything
  // seeded so far, so it's the top slice of the section, not the whole thing.
  const before = (await doeNuCardIds(page)).slice(0, seeded.length);
  expect(new Set(before)).toEqual(new Set(seeded));

  const first = page.locator(`nldd-card[data-card-id="${before[0]}"]`);
  await first.focus();
  await expect(first).toBeFocused();
  // Earlier specs on this worker can leave rows above "Doe nu", so the page may start scrolled.
  const startY = await page.evaluate(() => window.scrollY);
  expect(
    await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight),
  ).toBeGreaterThan(startY);

  await page.keyboard.press('Space');

  // Space is the browser's own scroll key again - no grab mode intercepts it.
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(startY);
  const after = (await doeNuCardIds(page)).slice(0, seeded.length);
  expect(after).toEqual(before);
});

test('Alt+ArrowDown moves a card and the debounced commit survives a reload', async ({
  page,
}) => {
  await login(page);
  const tag = `move-${test.info().workerIndex}`;
  const seeded = await seedDoeNuCards(page, tag, 3);
  await page.goto('/nog-te-doen');

  await expect(page.locator('nldd-card[data-card-id]').first()).toBeVisible();
  await waitForCardContent(page);
  // Same reasoning as the Space test: this batch is the top slice, and its
  // three cards are mutually adjacent there, so a one-step move stays within
  // the set instead of swapping with a card some other test left behind.
  const before = (await doeNuCardIds(page)).slice(0, seeded.length);
  expect(new Set(before)).toEqual(new Set(seeded));

  const firstCard = page.locator(`nldd-card[data-card-id="${before[0]}"]`);
  await firstCard.focus();
  await expect(firstCard).toBeFocused();

  // Arm before the keypress: the debounced PATCH fires 500ms after the last
  // move, so awaiting it also gives the debounce its time before we reload.
  const patched = page.waitForResponse(
    (r) =>
      r.url().includes(`/api/cards/${before[0]}`)
      && r.request().method() === 'PATCH'
      && r.ok(),
  );
  await page.keyboard.press('Alt+ArrowDown');

  const expectedOrder = [before[1], before[0], before[2]];
  await expect
    .poll(async () => (await doeNuCardIds(page)).slice(0, seeded.length))
    .toEqual(expectedOrder);
  await patched;

  await page.reload();
  await expect
    .poll(async () => (await doeNuCardIds(page)).slice(0, seeded.length))
    .toEqual(expectedOrder);
});

// Playwright's keyboard.press('Alt+j') dispatches event.key as the plain
// 'j' on Chromium (it does not emulate macOS Option-composition), so this
// exercises the Windows/Linux key-based branch of the move handler. The
// event.code-based branch (what actually fires Option+J on real macOS) is
// covered at the unit level in SortableSection.test.ts, where the mangled
// key can be simulated directly.
test('Alt+J moves a card down, same as Alt+ArrowDown', async ({ page }) => {
  await login(page);
  const tag = `letter-move-${test.info().workerIndex}`;
  const seeded = await seedDoeNuCards(page, tag, 3);
  await page.goto('/nog-te-doen');

  await expect(page.locator('nldd-card[data-card-id]').first()).toBeVisible();
  await waitForCardContent(page);
  const before = (await doeNuCardIds(page)).slice(0, seeded.length);
  expect(new Set(before)).toEqual(new Set(seeded));

  const firstCard = page.locator(`nldd-card[data-card-id="${before[0]}"]`);
  await firstCard.focus();
  await expect(firstCard).toBeFocused();

  await page.keyboard.press('Alt+j');

  const expectedOrder = [before[1], before[0], before[2]];
  await expect
    .poll(async () => (await doeNuCardIds(page)).slice(0, seeded.length))
    .toEqual(expectedOrder);
});

test('Alt+ArrowUp and Alt+ArrowDown both keep the moved card focused', async ({
  page,
}) => {
  await login(page);
  const tag = `focus-${test.info().workerIndex}`;
  const seeded = await seedDoeNuCards(page, tag, 3);
  await page.goto('/nog-te-doen');

  await expect(page.locator('nldd-card[data-card-id]').first()).toBeVisible();
  await waitForCardContent(page);
  const before = (await doeNuCardIds(page)).slice(0, seeded.length);
  expect(new Set(before)).toEqual(new Set(seeded));

  // Middle card moves up first, so both directions are exercised on cards
  // that stay within our own three-card slice.
  const middleCard = page.locator(`nldd-card[data-card-id="${before[1]}"]`);
  await middleCard.focus();
  await expect(middleCard).toBeFocused();

  await page.keyboard.press('Alt+ArrowUp');
  await expect
    .poll(async () => (await doeNuCardIds(page)).slice(0, seeded.length))
    .toEqual([before[1], before[0], before[2]]);
  // Chrome blurs a node that DOM-moves; this is the direction that used to lose focus.
  await expect(middleCard).toBeFocused();

  await page.keyboard.press('Alt+ArrowDown');
  await expect
    .poll(async () => (await doeNuCardIds(page)).slice(0, seeded.length))
    .toEqual([before[0], before[1], before[2]]);
  await expect(middleCard).toBeFocused();
});

test('Alt+ArrowDown scrolls the page to keep the moved card in view', async ({
  page,
}) => {
  await login(page);
  const tag = `scroll-down-${test.info().workerIndex}`;
  // Enough cards that repeatedly moving the top one down walks it past the
  // bottom of the viewport unless the page scrolls along - this is the bug:
  // moving up scrolled (as a side effect of refocusing), moving down did not.
  const seeded = await seedDoeNuCards(page, tag, 20);
  await page.goto('/nog-te-doen');

  await expect(page.locator('nldd-card[data-card-id]').first()).toBeVisible();
  await waitForCardContent(page);
  const before = (await doeNuCardIds(page)).slice(0, seeded.length);
  expect(new Set(before)).toEqual(new Set(seeded));

  const movingCard = page.locator(`nldd-card[data-card-id="${before[0]}"]`);
  await movingCard.focus();
  await expect(movingCard).toBeFocused();
  const viewportHeight = page.viewportSize()?.height ?? 0;
  // A card scrolled flush to an edge can sit a fraction of a pixel past it.
  const slack = 1;
  const startBox = await movingCard.boundingBox();
  expect(startBox!.y).toBeGreaterThanOrEqual(-slack);
  expect(startBox!.y + startBox!.height).toBeLessThanOrEqual(viewportHeight + slack);
  const lastCard = page.locator(`nldd-card[data-card-id="${before[before.length - 1]}"]`);
  expect((await lastCard.boundingBox())!.y).toBeGreaterThan(viewportHeight);

  for (let i = 0; i < seeded.length - 1; i++) {
    await page.keyboard.press('Alt+ArrowDown');
  }

  await expect
    .poll(async () => (await doeNuCardIds(page)).slice(0, seeded.length))
    .toEqual([...before.slice(1), before[0]]);

  await expect.poll(async () => {
    const box = await movingCard.boundingBox();
    if (!box) return null;
    return box.y >= -slack && box.y + box.height <= viewportHeight + slack;
  }).toBe(true);
});

test('j on a freshly loaded list focuses the first card', async ({ page }) => {
  await login(page);
  const tag = `cold-${test.info().workerIndex}`;
  await seedDoeNuCards(page, tag, 2);
  await page.goto('/nog-te-doen');
  await expect(page.locator('nldd-card[data-card-id]').first()).toBeVisible();

  // Read DOM order rather than the seed's creation order: "Doe nu" sorts by
  // position desc, so the last-created card renders first.
  const [firstId] = await doeNuCardIds(page);
  const first = page.locator(`nldd-card[data-card-id="${firstId}"]`);
  await expect(first).not.toBeFocused();

  await page.keyboard.press('j');
  await expect(first).toBeFocused();
});

/** Waits for a PATCH to `/api/cards/{id}` to settle. */
function cardPatched(page: Page, id: string) {
  return page.waitForResponse(
    (r) => r.url().includes(`/api/cards/${id}`)
      && r.request().method() === 'PATCH'
      && r.ok(),
  );
}

const undoButton = (page: Page) => page.getByRole('button', { name: 'Ongedaan maken' });

test('v completes the focused card, then z undoes it within the notification window', async ({ page }) => {
  await login(page);
  const tag = `v-${test.info().workerIndex}`;
  // Two cards: completing the top one must move real DOM focus to the one
  // right below it (focusAdjacentCard), not drop it to <body>. This relies
  // on TanStack's notifyManager deferring observer notifications past the
  // synchronous optimistic setQueryData in mutate() - see
  // useCardKeyboardNav.test.ts for why a mocked-mutation unit test can't
  // catch a regression here.
  // seedDoeNuCards returns ids in creation order (n=1, n=2, ...), but "Doe
  // nu" sorts by position desc, so the higher n (seeded[1]) renders on top
  // and focusAdjacentCard's idx+1 preference lands on seeded[0] below it.
  const [belowCardId, cardId] = await seedDoeNuCards(page, tag, 2);
  await page.goto('/nog-te-doen');

  const doeNu = page.locator('section[aria-label="Doe nu"]');
  const card = doeNu.locator(`nldd-card[data-card-id="${cardId}"]`);
  const nextCard = doeNu.locator(`nldd-card[data-card-id="${belowCardId}"]`);
  await expect(card).toBeVisible();
  await card.focus();
  await expect(card).toBeFocused();

  const completed = cardPatched(page, cardId);
  await page.keyboard.press('v');
  await completed;

  // Completing removes it from "Doe nu" (it moves to the collapsed "Voltooid" section).
  await expect(doeNu.locator(`nldd-card[data-card-id="${cardId}"]`)).toHaveCount(0);
  await expect(nextCard).toBeFocused();
  await expect(undoButton(page)).toBeVisible();

  // Stay well inside the 5s undo window - no slow assertions between here and 'z'.
  // 'v'/complete's undo goes through cancel-cleanup (cleanupNotification.ts), not a
  // plain PATCH - it cancels the scheduled Mattermost-unsave alongside
  // restoring completed_at.
  const undone = page.waitForResponse(
    (r) => r.url().includes(`/api/cards/${cardId}/cancel-cleanup`)
      && r.request().method() === 'POST'
      && r.ok(),
  );
  await page.keyboard.press('z');
  await undone;

  await expect(doeNu.locator(`nldd-card[data-card-id="${cardId}"]`)).toBeVisible();
});

test('d and l move the focused card between inbox sections, and z undoes each', async ({ page }) => {
  await login(page);
  const tag = `dl-${test.info().workerIndex}`;
  const [cardId] = await seedNieuwCards(page, tag, 1);
  await page.goto('/nog-te-doen');

  const nieuw = page.locator('section[aria-label="Nieuw"]');
  const doeNu = page.locator('section[aria-label="Doe nu"]');
  const card = nieuw.locator(`nldd-card[data-card-id="${cardId}"]`);
  await expect(card).toBeVisible();
  await card.focus();
  await expect(card).toBeFocused();

  // 'd': Nieuw -> Doe nu.
  const movedToDoeNu = cardPatched(page, cardId);
  await page.keyboard.press('d');
  await movedToDoeNu;
  await expect(nieuw.locator(`nldd-card[data-card-id="${cardId}"]`)).toHaveCount(0);
  await expect(doeNu.locator(`nldd-card[data-card-id="${cardId}"]`)).toBeVisible();
  await expect(undoButton(page)).toBeVisible();

  const undoneFromDoeNu = cardPatched(page, cardId);
  await undoButton(page).click();
  await undoneFromDoeNu;
  await expect(doeNu.locator(`nldd-card[data-card-id="${cardId}"]`)).toHaveCount(0);
  await expect(nieuw.locator(`nldd-card[data-card-id="${cardId}"]`)).toBeVisible();

  // 'l': Nieuw -> Backlog. Backlog is collapsed by default (see focus-view.spec.ts).
  const backlogToggle = page.getByRole('button', { name: /^Backlog/ });
  await backlogToggle.click();
  await expect(backlogToggle).toHaveAttribute('aria-expanded', 'true');
  const backlog = page.locator('section[aria-label="Backlog"]');

  await card.focus();
  await expect(card).toBeFocused();
  const movedToBacklog = page.waitForResponse(
    (r) => r.url().includes(`/api/cards/${cardId}/mark-viewed`) && r.request().method() === 'POST' && r.ok(),
  );
  await page.keyboard.press('l');
  await movedToBacklog;
  await expect(nieuw.locator(`nldd-card[data-card-id="${cardId}"]`)).toHaveCount(0);
  await expect(backlog.locator(`nldd-card[data-card-id="${cardId}"]`)).toBeVisible();
  await expect(undoButton(page)).toBeVisible();

  const undoneFromBacklog = cardPatched(page, cardId);
  await undoButton(page).click();
  await undoneFromBacklog;
  await expect(backlog.locator(`nldd-card[data-card-id="${cardId}"]`)).toHaveCount(0);
  await expect(nieuw.locator(`nldd-card[data-card-id="${cardId}"]`)).toBeVisible();
});

test('w moves the focused card to the reading list', async ({ page }) => {
  await login(page);
  const tag = `w-${test.info().workerIndex}`;
  const [cardId] = await seedNieuwCards(page, tag, 1);
  await page.goto('/nog-te-doen');

  const card = page.locator(`nldd-card[data-card-id="${cardId}"]`);
  await expect(card).toBeVisible();
  await card.focus();
  await expect(card).toBeFocused();

  const moved = cardPatched(page, cardId);
  await page.keyboard.press('w');
  await moved;

  await expect(page.locator(`nldd-card[data-card-id="${cardId}"]`)).toHaveCount(0);

  await page.goto('/leeslijst');
  await expect(page.locator(`nldd-card[data-card-id="${cardId}"]`)).toBeVisible();
});

test('r opens the card ready to reply, with real keyboard focus in the editor', async ({ page }) => {
  await login(page);
  const tag = `r-${test.info().workerIndex}`;
  const [cardId] = await seedNieuwCards(page, tag, 1);
  await page.goto('/nog-te-doen');

  const card = page.locator(`nldd-card[data-card-id="${cardId}"]`);
  await expect(card).toBeVisible();
  await card.focus();
  await expect(card).toBeFocused();

  await page.keyboard.press('r');

  const dialog = page.locator('nldd-window');
  await expect(dialog).toBeVisible();

  // Same locator convention as composer-link-formatting.spec.ts: the reply
  // editor is the only non-blockquote contenteditable in the modal.
  const replyEditor = dialog
    .locator('[contenteditable="true"]')
    .filter({ hasNot: page.locator('blockquote') })
    .last();
  await expect(replyEditor).toBeFocused();

  // The valuable assertion: real DOM focus, not just "the modal opened" -
  // typing lands in the editor without an extra click.
  await page.keyboard.type('hallo');
  await expect(replyEditor).toContainText('hallo');

  // Close via the button, not Escape: a focused contenteditable's keydown
  // arrives with `defaultPrevented` already true (a browser default action,
  // not app JS - reproduced with a plain click into the same editor, nothing
  // to do with 'r'), so the native <dialog> cancel-on-Escape algorithm never
  // sees an unprevented event and never fires. Pre-existing, unrelated to
  // this fix; tracked separately rather than asserted here.
  await dialog.getByRole('button', { name: 'Sluiten' }).click();
  await expect(dialog).toHaveCount(0);
});

// Pins the scope of the 'r' fix: the reply-focus request is one-shot and set
// only by the 'r' handler (CardRow.vue's requestReplyFocus). Opening the same
// card by click must leave nldd-window's own default focus (the dialog shell
// itself) alone - a card opened just to read must not steal the arrow keys
// and Escape semantics into a text field nobody asked to type in.
test('opening a card by click does not steal focus into the reply editor', async ({ page }) => {
  await login(page);
  const tag = `openclick-${test.info().workerIndex}`;
  const [cardId] = await seedNieuwCards(page, tag, 1);
  await page.goto('/nog-te-doen');

  const card = page.locator(`nldd-card[data-card-id="${cardId}"]`);
  await expect(card).toBeVisible();
  await card.click();

  const dialog = page.locator('nldd-window');
  await expect(dialog).toBeVisible();
  await expect(dialog).toBeFocused();

  const replyEditor = dialog
    .locator('[contenteditable="true"]')
    .filter({ hasNot: page.locator('blockquote') })
    .last();
  await expect(replyEditor).not.toBeFocused();
});

/**
 * Seed 2 "Nieuw" cards at a position far above anything else this worker's
 * database could hold (the "Nieuw" section renders in ascending position
 * order, unlike Doe nu/Backlog's descending drag order), so the second one
 * is deterministically the last card of the section regardless of what other
 * specs sharing this worker's database have seeded.
 */
async function seedLastNieuwCards(page: Page, tag: string): Promise<[string, string]> {
  const now = new Date().toISOString();
  const base = 1_800_000;
  const mk = (n: number) => ({
    id: crypto.randomUUID(),
    source: 'mattermost',
    source_id: `e2e-shortcuts-${tag}-${n}`,
    track: 'todo',
    started_at: null,
    completed_at: null,
    position: base + n,
    bubble_up_at: null,
    viewed_at: null,
    source_data: {
      post_id: `e2e-shortcuts-post-${tag}-${n}`,
      channel_id: 'ch1',
      channel_name: 'tc',
      permalink: 'https://example.com/t/pl/p',
      thread_root_id: null,
    },
    notes: '',
    created_at: now,
    updated_at: now,
  });
  const bundle = {
    format_version: 1,
    exported_at: now,
    encrypted: false,
    data: {
      cards: [mk(1), mk(2)],
      settings: { sync_interval_seconds: 300, theme: 'system', open_links_in_desktop_app: false },
    },
  };
  const resp = await page.context().request.post('/api/me/import', {
    data: { mode: 'merge', bundle },
  });
  if (!resp.ok()) {
    throw new Error(`shortcuts seed import failed: ${resp.status()} ${await resp.text()}`);
  }
  const stub = await ensureCardContentStub(page);
  for (const n of [1, 2]) {
    stub.set(`e2e-shortcuts-${tag}-${n}`, {
      message: `shortcuts seed ${tag} ${n}`,
      author_display_name: 'IB',
      channel_display_name: 'tc',
      team_name: 't',
    });
  }
  const firstId = await findCardIdBySourceId(page.request, `e2e-shortcuts-${tag}-1`);
  const secondId = await findCardIdBySourceId(page.request, `e2e-shortcuts-${tag}-2`);
  return [firstId, secondId];
}

/** Locator for the open card modal, addressed the same way as the ? dialog. */
function cardModal(page: Page) {
  return page.locator('nldd-window');
}

test('j inside the open card steps to the next one without closing the modal', async ({ page }) => {
  await login(page);
  const tag = `open-jk-${test.info().workerIndex}`;
  const [, cardId] = await seedDoeNuCards(page, tag, 2);
  await page.goto('/nog-te-doen');

  const top = page.locator(`nldd-card[data-card-id="${cardId}"]`);
  await expect(top).toBeVisible();
  await top.click();

  const dialog = cardModal(page);
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(`shortcuts seed ${tag} 2`);

  await page.keyboard.press('j');

  // Same modal instance, not a close-then-reopen: exactly one nldd-window
  // throughout, now showing the next card's content.
  await expect(dialog).toHaveCount(1);
  await expect(dialog).toContainText(`shortcuts seed ${tag} 1`);
  await expect(dialog).not.toContainText(`shortcuts seed ${tag} 2`);

  await page.keyboard.press('k');
  await expect(dialog).toContainText(`shortcuts seed ${tag} 2`);
});

test('an opened card stays in Nieuw until a category is chosen', async ({ page }) => {
  await login(page);
  const tag = `open-nieuw-${test.info().workerIndex}`;
  const [cardId] = await seedNieuwCards(page, tag, 1);
  await page.goto('/nog-te-doen');

  const inSection = (label: string) =>
    page.locator(`section[aria-label="${label}"] nldd-card[data-card-id="${cardId}"]`);
  await inSection('Nieuw').click();
  const dialog = cardModal(page);
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('nldd-toggle-button[text="Nieuw"]')).toHaveJSProperty('selected', true);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);

  // From the server, so a write that the open caused would show.
  await page.reload();
  await expect(inSection('Nieuw')).toBeVisible();

  await inSection('Nieuw').click();
  const moved = cardPatched(page, cardId);
  await dialog.locator('nldd-toggle-button[text="Backlog"]').click();
  await moved;
  await page.keyboard.press('Escape');
  await page.reload();
  await page.getByRole('button', { name: /^Backlog/ }).click();
  await expect(inSection('Backlog')).toBeVisible();
  await expect(inSection('Nieuw')).toHaveCount(0);
});

test('v completes the open card and lands on the next one', async ({ page }) => {
  await login(page);
  const tag = `open-v-${test.info().workerIndex}`;
  // Same DOM-order caveat as the list-level 'v' test above: "Doe nu" sorts
  // by position desc, so seeded[1] (higher position) renders on top.
  const [, cardId] = await seedDoeNuCards(page, tag, 2);
  await page.goto('/nog-te-doen');

  const top = page.locator(`nldd-card[data-card-id="${cardId}"]`);
  await expect(top).toBeVisible();
  await top.click();

  const dialog = cardModal(page);
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(`shortcuts seed ${tag} 2`);

  const completed = cardPatched(page, cardId);
  await page.keyboard.press('v');
  await completed;

  await expect(dialog).toHaveCount(1);
  await expect(dialog).toContainText(`shortcuts seed ${tag} 1`);
});

test('d acts on the open card and stays on it', async ({ page }) => {
  await login(page);
  const tag = `open-d-${test.info().workerIndex}`;
  const [firstId] = await seedNieuwCards(page, tag, 2);
  await page.goto('/nog-te-doen');

  const first = page.locator(`nldd-card[data-card-id="${firstId}"]`);
  await expect(first).toBeVisible();
  await first.click();

  const dialog = cardModal(page);
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(`shortcuts seed ${tag} 1`);

  const moved = cardPatched(page, firstId);
  await page.keyboard.press('d');
  await moved;

  // Deliberate exception: even though a next card exists in the same
  // section, 'd' does not advance - the modal keeps showing the same card.
  await expect(dialog).toHaveCount(1);
  await expect(dialog).toContainText(`shortcuts seed ${tag} 1`);
});

test('an advancing action on the last card of a section closes the modal', async ({ page }) => {
  await login(page);
  const tag = `open-last-${test.info().workerIndex}`;
  const [, secondId] = await seedLastNieuwCards(page, tag);
  await page.goto('/nog-te-doen');

  const second = page.locator(`nldd-card[data-card-id="${secondId}"]`);
  await expect(second).toBeVisible();
  await second.click();

  const dialog = cardModal(page);
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(`shortcuts seed ${tag} 2`);

  const moved = cardPatched(page, secondId);
  await page.keyboard.press('w');
  await moved;

  await expect(dialog).toHaveCount(0);
});

test('r focuses the reply editor from inside the already-open card', async ({ page }) => {
  await login(page);
  const tag = `open-r-${test.info().workerIndex}`;
  const [cardId] = await seedNieuwCards(page, tag, 1);
  await page.goto('/nog-te-doen');

  const card = page.locator(`nldd-card[data-card-id="${cardId}"]`);
  await expect(card).toBeVisible();
  await card.click();

  const dialog = cardModal(page);
  await expect(dialog).toBeVisible();
  // Clicking to open must not steal focus into the reply editor (covered
  // separately above) - confirm the starting point before pressing 'r'.
  const replyEditor = dialog
    .locator('[contenteditable="true"]')
    .filter({ hasNot: page.locator('blockquote') })
    .last();
  await expect(replyEditor).not.toBeFocused();

  await page.keyboard.press('r');
  await expect(replyEditor).toBeFocused();

  await page.keyboard.type('hallo');
  await expect(replyEditor).toContainText('hallo');
});

// A real key press: a synthetic keydown never becomes the button's click.
test('Enter and Space on a button in a card use that button, and do not open the card', async ({ page }) => {
  await login(page);
  const [cardId] = await seedNieuwCards(page, `enter-${test.info().workerIndex}`, 1);
  await page.goto('/nog-te-doen');
  const card = page.locator(`nldd-card[data-card-id="${cardId}"]`);
  const trigger = card.getByRole('button', { name: 'Bubble up' });

  for (const key of ['Enter', 'Space']) {
    await trigger.focus();
    await page.keyboard.press(key);
    await expect(trigger).toHaveAttribute('aria-expanded', 'true');
    await expect(page.locator('nldd-window')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  }

  await card.focus();
  await page.keyboard.press('Enter');
  await expect(cardModal(page)).toBeVisible();
});

test('b opens the bubble popover with focus inside it', async ({ page }) => {
  await login(page);
  const tag = `b-${test.info().workerIndex}`;
  const [cardId] = await seedNieuwCards(page, tag, 1);
  await page.goto('/nog-te-doen');

  const card = page.locator(`nldd-card[data-card-id="${cardId}"]`);
  await expect(card).toBeVisible();
  await card.focus();
  await expect(card).toBeFocused();

  await page.keyboard.press('b');

  const popover = page.getByRole('dialog', { name: 'Plannen', exact: true });
  await expect(popover).toBeVisible();
  await expect(popover).toBeFocused();

  await page.keyboard.press('Escape');
  await expect(popover).toHaveCount(0);
  await expect(card).toBeFocused();
});

test('the bubble popover is a bottom sheet on a phone and its rows answer to the arrow keys', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await login(page);
  const tag = `b-phone-${test.info().workerIndex}`;
  const [cardId] = await seedNieuwCards(page, tag, 1);
  await page.goto('/nog-te-doen');
  const card = page.locator(`nldd-card[data-card-id="${cardId}"]`);
  await expect(card).toBeVisible();
  await card.focus();
  await page.keyboard.press('b');

  const popover = page.getByRole('dialog', { name: 'Plannen', exact: true });
  await expect(popover).toBeFocused();
  await expect.poll(async () => {
    const box = (await popover.boundingBox())!;
    return [box.x, box.width, box.y + box.height];
  }).toEqual([0, 320, 700]);
  await expect.poll(() => isFullyInViewport(page, popover)).toBe(true);

  const rows = popover.getByRole('listitem').getByRole('button');
  await expect(popover.getByRole('button', { name: 'Zelf kiezen…' })).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(rows.first()).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(rows.nth(1)).toBeFocused();
  await page.keyboard.press('End');
  await expect(rows.last()).toBeFocused();
});

/** Bounding box fully inside the current viewport (both axes). */
async function isFullyInViewport(page: Page, locator: ReturnType<Page['locator']>): Promise<boolean> {
  const box = await locator.boundingBox();
  if (!box) return false;
  const { width, height } = page.viewportSize() ?? { width: 0, height: 0 };
  return box.x >= 0 && box.y >= 0 && box.x + box.width <= width && box.y + box.height <= height;
}

/**
 * Seeds a single "Nieuw" card with a caller-supplied message, so the modal
 * body has enough content to push CardActions (and its bubble-up trigger)
 * below the fold - reproducing the reported bug without any manual scroll.
 */
async function seedLongNieuwCard(page: Page, tag: string, message: string): Promise<string> {
  const now = new Date().toISOString();
  const bundle = {
    format_version: 1,
    exported_at: now,
    encrypted: false,
    data: {
      cards: [{
        id: crypto.randomUUID(),
        source: 'mattermost',
        source_id: `e2e-shortcuts-${tag}-1`,
        track: 'todo',
        started_at: null,
        completed_at: null,
        position: 1_900_000,
        bubble_up_at: null,
        viewed_at: null,
        source_data: {
          post_id: `e2e-shortcuts-post-${tag}-1`,
          channel_id: 'ch1',
          channel_name: 'tc',
          permalink: 'https://example.com/t/pl/p',
          thread_root_id: null,
        },
        notes: '',
        created_at: now,
        updated_at: now,
      }],
      settings: { sync_interval_seconds: 300, theme: 'system', open_links_in_desktop_app: false },
    },
  };
  const resp = await page.context().request.post('/api/me/import', {
    data: { mode: 'merge', bundle },
  });
  if (!resp.ok()) {
    throw new Error(`shortcuts seed import failed: ${resp.status()} ${await resp.text()}`);
  }
  const stub = await ensureCardContentStub(page);
  stub.set(`e2e-shortcuts-${tag}-1`, {
    message,
    author_display_name: 'IB',
    channel_display_name: 'tc',
    team_name: 't',
  });
  return findCardIdBySourceId(page.request, `e2e-shortcuts-${tag}-1`);
}

// The reported bug: a card long enough to scroll puts CardActions - and the
// bubble-up trigger it opens - below the fold. The popover positions itself
// from the trigger's rect, so opening it there used to render it off-screen.
test('b on a long open card scrolls the bubble popover into view', async ({ page }) => {
  await login(page);
  const tag = `b-modal-scroll-${test.info().workerIndex}`;
  const longMessage = Array.from(
    { length: 200 },
    (_, i) => `- Regel ${i + 1} met genoeg tekst om de kaart te laten scrollen.`,
  ).join('\n');
  const cardId = await seedLongNieuwCard(page, tag, longMessage);
  await page.goto('/nog-te-doen');

  const card = page.locator(`nldd-card[data-card-id="${cardId}"]`);
  await expect(card).toBeVisible();
  await card.click();

  const dialog = cardModal(page);
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('Regel 1 met genoeg tekst');

  const popover = page.getByRole('dialog', { name: 'Plannen', exact: true });
  await page.keyboard.press('b');
  await expect(popover).toBeVisible();
  await expect.poll(() => isFullyInViewport(page, popover)).toBe(true);

  await page.keyboard.press('Escape');
});

// Same class of bug on the list: focus does not move once set, so a page
// scroll after focusing (without touching the card again) can carry the
// focused row - and its bubble trigger - off-screen while it still owns 'b'.
test('b on a list card scrolled out of view scrolls the bubble popover into view', async ({ page }) => {
  await login(page);
  const tag = `b-list-scroll-${test.info().workerIndex}`;
  const seeded = await seedNieuwCards(page, tag, 40);
  await page.goto('/nog-te-doen');

  const first = page.locator(`nldd-card[data-card-id="${seeded[0]}"]`);
  await expect(first).toBeVisible();
  await first.focus();
  await expect(first).toBeFocused();

  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await expect.poll(() => isFullyInViewport(page, first)).toBe(false);
  await expect(first).toBeFocused();

  const popover = page.getByRole('dialog', { name: 'Plannen', exact: true });
  await page.keyboard.press('b');
  await expect(popover).toBeVisible();
  await expect.poll(() => isFullyInViewport(page, popover)).toBe(true);

  await page.keyboard.press('Escape');
});

// A lone keycap letter is the unshifted key; Playwright would add Shift for "C".
function pressesFor(hint: string): string[] {
  const names: Record<string, string> = { Ctrl: 'Control', '⌘': 'Meta', '⌥': 'Alt' };
  return hint.split(' ').map((step) => (/^[A-Z]$/.test(step)
    ? step.toLowerCase()
    : step.split('+').map((k) => names[k] ?? k).join('+')));
}

async function pressHint(page: Page, hint: string | null) {
  expect(hint, 'shortcut hint').toBeTruthy();
  for (const p of pressesFor(hint!)) await page.keyboard.press(p);
}

test('keys show in tooltips only: none in the menu or on the undo button', async ({ page }) => {
  await login(page);
  const [cardId] = await seedNieuwCards(page, `hint-rest-${test.info().workerIndex}`, 1);
  await page.goto('/leeslijst');
  await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await expect(page.locator('nldd-menu-item[value="compose"]')).toBeVisible();
  await expect(page.locator('nldd-menu-item[shortcut]')).toHaveCount(0);
  await page.keyboard.press('Escape');

  await page.goto('/nog-te-doen');
  const card = page.locator(`nldd-card[data-card-id="${cardId}"]`);
  await expect(card).toBeVisible();
  await waitForCardContent(page);
  // An icon button draws its key in the tooltip, so that one keeps it.
  await expect(card.locator('nldd-icon-button[accessible-label="Voltooi"]')).toHaveAttribute('shortcut', 'V');
  await card.focus();
  const moved = page.waitForResponse((r) => r.url().includes('/api/cards/') && r.request().method() !== 'GET');
  await page.keyboard.press('l');
  await moved;

  const action = page.locator('nldd-notification nldd-button[slot="actions"]');
  await expect(action).toBeVisible();
  await expect(action).not.toHaveAttribute('shortcut');
});

test('the open card\'s status buttons name the keys that act on it', async ({ page }) => {
  await login(page);
  const tag = `hint-open-${test.info().workerIndex}`;
  const [, cardId] = await seedDoeNuCards(page, tag, 2);
  await page.goto('/nog-te-doen');
  const card = page.locator(`nldd-card[data-card-id="${cardId}"]`);
  await expect(card).toBeVisible();
  await waitForCardContent(page);
  await card.click();
  const dialog = cardModal(page);
  await expect(dialog).toContainText(`shortcuts seed ${tag} 2`);

  // Modifier combos belong to the composer, covered by the toolbar test. The
  // locator pierces shadow roots, and an NLDD control keeps a tooltip of its own
  // in there: only the hints we set on light-DOM elements count.
  const hints = await dialog.locator('[shortcut]').evaluateAll(
    (els) => els
      .filter((el) => el.getRootNode() === document)
      .map((el) => el.getAttribute('shortcut')!)
      .filter((h) => !h.includes('+')),
  );
  expect(hints.sort()).toEqual(['B', 'D', 'L', 'V', 'W']);

  const backlogHint = await dialog
    .locator('nldd-toggle-button[text="Backlog"]')
    .getAttribute('shortcut');
  const toBacklog = cardPatched(page, cardId);
  await pressHint(page, backlogHint);
  expect((await toBacklog).request().postDataJSON()).toMatchObject({
    started_at: null, completed_at: null, bubble_up_at: null,
  });
});

async function openCardEditor(page: Page, tag: string) {
  await login(page);
  const [cardId] = await seedDoeNuCards(page, `${tag}-${test.info().workerIndex}`, 1);
  await page.goto('/nog-te-doen');
  const card = page.locator(`nldd-card[data-card-id="${cardId}"]`);
  await expect(card).toBeVisible();
  await waitForCardContent(page);
  await card.click();
  const dialog = cardModal(page);
  await dialog.locator('.cm-content').click();
  return dialog;
}

for (const key of ['bold', 'italic', 'code']) {
  test(`the ${key} toolbar button names the key the editor binds`, async ({ page }) => {
    const dialog = await openCardEditor(page, `hint-${key}`);
    const button = dialog.locator(`[data-testid="fmt-${key}"]`);
    const hint = await button.getAttribute('shortcut');
    await page.keyboard.type('woord');
    await page.keyboard.press('Shift+Home');
    await expect(button).toHaveAttribute('appearance', 'neutral-transparent');
    await pressHint(page, hint);
    await expect(button).not.toHaveAttribute('appearance', 'neutral-transparent');
    await pressHint(page, hint);
    await expect(button).toHaveAttribute('appearance', 'neutral-transparent');
  });
}

test('the link toolbar button names the key that opens the link bar', async ({ page }) => {
  const dialog = await openCardEditor(page, 'hint-link');
  await pressHint(page, await dialog.locator('[data-testid="fmt-link"]').getAttribute('shortcut'));
  await expect(dialog.locator('[data-testid="linkbar-apply"]')).toBeVisible();
});
