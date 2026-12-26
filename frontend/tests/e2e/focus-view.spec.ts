import { expect, test } from './fixtures/stack';
import { ensureCardContentStub } from './fixtures/cardContent';
import { login } from './fixtures/login';

/**
 * The e2e stack connects no Mattermost account, so the Focus route shows
 * its EmptyState until cards exist. Seed inbox cards across distinct
 * stages via the import endpoint so the Focus view actually renders and
 * its section headers / card a11y can be asserted for real.
 */
function sectionToggle(page: import('@playwright/test').Page, key: string) {
  // A card action carries the same words as its section header ("Naar doe nu"),
  // so anchor the toggle on the panel it controls instead of on its name.
  return page.locator(`button[aria-controls="section-body-${key}"]`);
}

async function seedTodoCards(page: import('@playwright/test').Page) {
  const now = new Date().toISOString();
  const past = new Date(Date.now() - 3_600_000).toISOString();
  const tag = process.pid;
  const mk = (n: number, stage: 'nieuw' | 'doe-nu' | 'voltooid') => ({
    id: crypto.randomUUID(),
    source: 'mattermost',
    source_id: `e2e-inbox-src-${stage}-${tag}-${n}`,
    track: 'todo',
    started_at: stage === 'doe-nu' ? past : null,
    completed_at: stage === 'voltooid' ? past : null,
    position: n * 100,
    bubble_up_at: null,
    viewed_at: stage === 'nieuw' ? null : past,
    source_data: {
      post_id: `e2e-inbox-post-${stage}-${tag}-${n}`,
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
      cards: [mk(1, 'nieuw'), mk(2, 'doe-nu'), mk(3, 'voltooid')],
      settings: { sync_interval_seconds: 300, theme: 'system', open_links_in_desktop_app: false },
    },
  };
  const resp = await page.context().request.post('/api/me/import', {
    data: { mode: 'merge', bundle },
  });
  if (!resp.ok()) {
    throw new Error(`inbox seed import failed: ${resp.status()} ${await resp.text()}`);
  }
  const stub = await ensureCardContentStub(page);
  for (const [n, stage] of [[1, 'nieuw'], [2, 'doe-nu'], [3, 'voltooid']] as const) {
    stub.set(`e2e-inbox-src-${stage}-${tag}-${n}`, {
      message: `inbox seed ${stage}`,
      author_display_name: 'IB',
      channel_display_name: 'tc',
      team_name: 't',
    });
  }
}

test.describe('Focus-view', () => {
  test('default route toont de vaste Focus-sectieheaders', async ({ page }) => {
    await login(page);
    await seedTodoCards(page);
    await page.goto('/nog-te-doen');

    // Cards seeded -> Focus view renders (not EmptyState). Assert the five
    // always-present card-section headers. Section headers are the
    // collapsible buttons (aria-expanded), so the per-card quick-action
    // buttons ("Naar doe nu" etc.) don't collide. "Wacht op verzending"
    // (Queued) and "Verzendproblemen" (Problems) are intentionally not
    // asserted: they only render when there are scheduled/failed posts.
    for (const label of ['Doe nu', 'Nieuw', 'Backlog', 'Bubble up in de toekomst', 'Voltooid']) {
      await expect(
        page.locator('button[aria-expanded]', { hasText: new RegExp(label, 'i') }),
      ).toBeVisible();
    }
  });

  test('legacy /bord URL redirect naar Nog te doen', async ({ page }) => {
    await login(page);
    await page.goto('/bord');
    await expect(page).toHaveURL('/nog-te-doen');
  });

  test('Doe nu en Nieuw zijn default open, anderen dicht', async ({ page }) => {
    await page.context().clearCookies();
    await page.addInitScript(() => localStorage.clear());
    await login(page);
    await seedTodoCards(page);
    await page.goto('/nog-te-doen');

    await expect(sectionToggle(page, 'doe-nu')).toHaveAttribute('aria-expanded', 'true');
    await expect(sectionToggle(page, 'nieuw')).toHaveAttribute('aria-expanded', 'true');
    await expect(sectionToggle(page, 'backlog')).toHaveAttribute('aria-expanded', 'false');
    await expect(sectionToggle(page, 'voltooid')).toHaveAttribute('aria-expanded', 'false');
  });

  test('team-breadcrumb anchor links to channel URL (https or mattermost://)', async ({ page }) => {
    await login(page);
    await seedTodoCards(page);
    await page.goto('/nog-te-doen');
    await expect(page.locator('nldd-card[data-card-id]').first()).toBeVisible();

    // At least one breadcrumb-anchor must point at a channel URL. Scheme
    // depends on the user's "open links in desktop app" preference (default
    // https) — assert either is acceptable.
    const breadcrumbLink = page.locator('a[href*="/channels/"]').first();
    await expect(breadcrumbLink).toHaveAttribute('href', /^(https|mattermost):\/\//);
  });

  test('inbox-kaart heeft role=article + data-card-id + tabindex=0', async ({ page }) => {
    await login(page);
    await seedTodoCards(page);
    await page.goto('/nog-te-doen');

    const card = page.locator('nldd-card[data-card-id]').first();
    await expect(card).toBeVisible();
    await expect(card).toHaveAttribute('role', 'article');
    await expect(card).toHaveAttribute('tabindex', '0');
  });

  test('the Bubble up row action opens its picker as a dialog', async ({ page }) => {
    await login(page);
    await seedTodoCards(page);
    await page.goto('/nog-te-doen');

    const card = page.locator('nldd-card[data-card-id]').filter({ hasText: 'inbox seed nieuw' }).first();
    await card.hover();
    const trigger = card.getByRole('button', { name: 'Bubble up' });
    // The name is the tooltip text: nldd-icon-button shows its label there.
    await expect(trigger).toHaveAccessibleName(/^Bubble up\.\.\./);
    await expect(trigger).toHaveAttribute('aria-haspopup', 'dialog');
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');

    const picker = page.getByRole('dialog', { name: 'Plannen', exact: true });
    await trigger.click();
    await expect(picker).toBeVisible();
    await expect(trigger).toHaveAttribute('aria-expanded', 'true');

    await trigger.click();
    await expect(picker).toHaveCount(0);
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  });

  test('zoekbalk laat sectie dicht als geen hits in collapsed sectie', async ({ page }) => {
    await page.addInitScript(() => localStorage.clear());
    await login(page);
    await seedTodoCards(page);
    await page.goto('/nog-te-doen');

    const doeNu = sectionToggle(page, 'doe-nu');
    // Sluit Doe nu eerst
    await doeNu.click();
    await expect(doeNu).toHaveAttribute('aria-expanded', 'false');

    // Search-veld zit verborgen in de TopNav-dropdown; activeer via "/" -shortcut.
    await page.keyboard.press('/');
    const search = page.getByRole('searchbox', { name: /zoeken/i });
    await expect(search).toBeFocused();
    await search.fill('xyz-non-matching-' + Date.now());
    // Geen hits -> sectie blijft dicht
    await expect(doeNu).toHaveAttribute('aria-expanded', 'false');
  });
});
