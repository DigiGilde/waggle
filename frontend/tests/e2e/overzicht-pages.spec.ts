/**
 * The three read-only overview pages introduced alongside retention:
 * /concept-berichten (drafts), /uitgaande-post (scheduled/sent posts) and
 * /notities (cards with a note). Clicking a row opens the message on a page
 * under that of the overview, so closing it drops you back into the list you
 * were working through.
 *
 * Seeding: a card cannot be created directly (no POST /api/cards), so each
 * test imports one via POST /api/me/import - the same endpoint the import
 * wizard calls, but hit directly since the wizard UI itself is already
 * covered by outgoing-posts-in-export.spec.ts and
 * schedule-expired-after-import.spec.ts. Drafts, scheduled posts and notes
 * are then seeded on that card through their own REST endpoints.
 */
import type { Locator, Page } from '@playwright/test';
import { expect, test } from './fixtures/stack';

import type { ScheduledPostList } from '../../src/types/api';
import { ensureCardContentStub, type CardContentOverrides } from './fixtures/cardContent';
import { findCardIdBySourceId, login } from './fixtures/login';
import { mainPage, menu, messagePage, panel } from './fixtures/page';

// The card's own message is served by the content endpoint, not stored with
// the card, so importing one is two steps: the row, then its content.
async function importCard(
  page: Page,
  sourceId: string,
  message: string,
  content: CardContentOverrides = {},
): Promise<string> {
  const request = page.context().request;
  const pastDate = new Date(Date.now() - 60_000).toISOString();
  const bundle = {
    format_version: 1,
    exported_at: new Date().toISOString(),
    encrypted: false,
    data: {
      cards: [
        {
          id: crypto.randomUUID(),
          source: 'mattermost',
          source_id: sourceId,
          track: 'todo',
          started_at: pastDate,
          completed_at: null,
          position: 100,
          bubble_up_at: null,
          viewed_at: null,
          source_data: {
            post_id: 'e2e-post-' + sourceId,
            channel_id: 'ch1',
            channel_name: 'town-square',
            permalink: 'https://example.com/team1/pl/post1',
            thread_root_id: null,
          },
          notes: '',
          created_at: pastDate,
          updated_at: pastDate,
        },
      ],
      settings: {
        sync_interval_seconds: 300,
        theme: 'system',
        open_links_in_desktop_app: false,
      },
      outgoing_posts: [],
    },
  };

  const resp = await request.post('/api/me/import', { data: { mode: 'merge', bundle } });
  if (!resp.ok()) {
    throw new Error(`import failed: ${resp.status()} ${await resp.text()}`);
  }
  const stub = await ensureCardContentStub(page);
  stub.set(sourceId, {
    message,
    author_display_name: 'Test User',
    channel_display_name: '',
    team_name: 'team1',
    ...content,
  });
  return findCardIdBySourceId(request, sourceId);
}

// Elements inside `root` that end past its right edge, 1px of rounding aside.
function spill(root: Locator): Promise<string[]> {
  return root.evaluate((el) => {
    const edge = el.getBoundingClientRect().right;
    return [...el.querySelectorAll('*')].flatMap((child) => {
      const past = Math.round(child.getBoundingClientRect().right - edge);
      return past > 1 ? [`${child.localName}.${child.getAttribute('class') ?? ''} +${past}px`] : [];
    });
  });
}

// The e2e stack has no Mattermost, so nothing fails by itself: report the post as failed.
async function reportFailed(
  page: Page,
  path: string,
  content: string,
  detail: string,
  error: string,
): Promise<void> {
  await page.route(
    (url) => url.pathname === path,
    async (route) => {
      const response = await route.fetch();
      const body = (await response.json()) as ScheduledPostList;
      for (const post of body.items) {
        if (post.content === content) {
          Object.assign(post, { state: 'failed', cancellation_detail: detail, last_error: error });
        }
      }
      await route.fulfill({ response, json: body });
    },
  );
}

// Timestamp entropy on top of process.pid: the tests in this file each import
// their own card, and all run in the same node process, so pid alone is not
// enough to keep their source_ids apart.
const runId = `${process.pid}-${Date.now()}`;

test.describe("Overzichtspagina's", () => {
  test('een concept verschijnt op /concept-berichten en opent de bijbehorende kaart', async ({
    page,
  }) => {
    await login(page);

    const cardMessage = `origineel bericht voor de conceptentest ${runId}`;
    const cardId = await importCard(page, `e2e-overzicht-concept-${runId}`, cardMessage);

    const draftContent = `nog niet af ${runId}`;
    const draftResp = await page.context().request.put(`/api/cards/${cardId}/draft`, {
      data: { content: draftContent, file_refs: [] },
    });
    expect(draftResp.ok()).toBe(true);

    await page.goto('/concept-berichten');
    await expect(page.getByRole('heading', { name: 'Concepten' })).toBeVisible();

    const row = page.getByText(draftContent);
    await expect(row).toBeVisible();

    // The row shows what the draft replies to: the channel breadcrumb plus
    // the original message.
    await expect(page.getByText('town-square').first()).toBeVisible();
    await expect(page.getByText(cardMessage)).toBeVisible();
    // The draft itself sits under a real "Antwoord" heading, not an inline label.
    await expect(page.getByRole('heading', { name: 'Antwoord' }).first()).toBeVisible();

    await row.click();

    // The message stays under this overview and does not jump to Nog te doen.
    const opened = messagePage(page);
    await expect(opened).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`/concept-berichten/${cardId}$`));
    // The message appears twice (a collapsed-thread summary button plus the
    // full body); .first() is enough to prove the right card opened.
    await expect(opened.getByText(cardMessage).first()).toBeVisible();

    // Closing it returns you to the list you were working through.
    await page.keyboard.press('Escape');
    await expect(opened).toBeHidden();
    await expect(page).toHaveURL(/\/concept-berichten$/);
    await expect(row).toBeVisible();
  });

  test('/uitgaande-post en /notities laden, tonen geseede items en openen de kaart', async ({
    page,
  }) => {
    await login(page);

    const cardMessage = `origineel bericht voor de uitgaande-post/notities-test ${runId}`;
    const cardId = await importCard(page, `e2e-overzicht-outbox-notes-${runId}`, cardMessage);

    const scheduledContent = `geplande post ${runId}`;
    const scheduledResp = await page.context().request.post(`/api/cards/${cardId}/scheduled-posts`, {
      data: {
        content: scheduledContent,
        scheduled_at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
        abort_on_thread_change: false,
        mark_card_done_on_send: false,
        file_refs: [],
        sequence: 0,
      },
    });
    expect(scheduledResp.ok()).toBe(true);

    await page.goto('/uitgaande-post');
    // Nothing failed, so it opens with what is waiting.
    await expect(page.getByRole('heading', { level: 1, name: 'Wacht op verzending' })).toBeVisible();
    await expect(page).toHaveURL(/\/uitgaande-post\/wacht$/);
    // Proves the outbox query actually returned the seeded row, not just an
    // empty list under a static heading.
    await expect(page.getByText(scheduledContent)).toBeVisible();
    // The reply sits under a real "Antwoord" heading, like the other overviews.
    await expect(page.getByRole('heading', { name: 'Antwoord' }).first()).toBeVisible();

    // The whole card is one button, laid over the reply text and the rest.
    const row = page
      .locator('nldd-card', { hasText: scheduledContent })
      .getByRole('button', { name: /^Open kaart/ });
    await row.click();
    // The message stays under this overview and does not jump to Nog te doen.
    const opened = messagePage(page);
    await expect(opened).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`/uitgaande-post/wacht/${cardId}$`));
    await expect(opened.getByText(cardMessage).first()).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(opened).toBeHidden();
    await expect(page).toHaveURL(/\/uitgaande-post\/wacht$/);
    await expect(row).toBeFocused();

    const noteContent = `notitie bij deze kaart ${runId}`;
    const noteResp = await page.context().request.put(`/api/cards/${cardId}/notes`, {
      data: { notes: noteContent },
    });
    expect(noteResp.ok()).toBe(true);

    await page.goto('/notities');
    await expect(page.getByRole('heading', { name: 'Notities' })).toBeVisible();
    const noteRow = page.getByText(noteContent);
    await expect(noteRow).toBeVisible();
    // The note renders as a headed block under a divider, without an icon.
    await expect(page.getByRole('heading', { name: 'Notitie' }).first()).toBeVisible();

    await noteRow.click();
    await expect(opened).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`/notities/${cardId}$`));
    await expect(opened.getByText(cardMessage).first()).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(opened).toBeHidden();
    await expect(page).toHaveURL(/\/notities$/);
    await expect(noteRow).toBeVisible();
  });

  test('Uitgaande post opent bij wat mislukt is, en het paneel leidt naar de rest', async ({
    page,
  }) => {
    await login(page);
    const cardId = await importCard(
      page,
      `e2e-overzicht-categories-${runId}`,
      `origineel bericht voor de categorieën-test ${runId}`,
    );
    const failed = `niet verzonden ${runId}`;
    const waiting = `nog te verzenden ${runId}`;
    for (const content of [failed, waiting]) {
      const resp = await page.context().request.post(`/api/cards/${cardId}/scheduled-posts`, {
        data: {
          content,
          scheduled_at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
          abort_on_thread_change: false,
          mark_card_done_on_send: false,
          file_refs: [],
          sequence: 0,
        },
      });
      expect(resp.ok()).toBe(true);
    }
    await reportFailed(page, '/api/scheduled-posts', failed, 'HTTP 502', 'timeout');
    const title = (name: string) => page.getByRole('heading', { level: 1, name });
    const category = (name: RegExp) => panel(page, 'Categorieën').getByRole('link', { name });

    await page.goto('/notities');
    await expect(title('Notities')).toBeVisible();
    // Until Waggle knows that it failed, the menu leads to what is waiting.
    await expect(page.getByRole('button', { name: 'Bekijk in Uitgaande post' })).toBeVisible();
    await menu(page).getByRole('link', { name: /^Uitgaande post/ }).click();
    await expect(title('Mislukt')).toBeFocused();
    await expect(page).toHaveTitle('Mislukt - Uitgaande post - Waggle');
    await expect(category(/^Mislukt 1$/)).toHaveAttribute('aria-current', 'page');
    await expect(mainPage(page).getByText(failed)).toBeVisible();
    await expect(mainPage(page).getByText(waiting)).toHaveCount(0);

    await category(/^Wacht op verzending/).click();
    await expect(title('Wacht op verzending')).toBeFocused();
    await expect(mainPage(page).getByText(waiting)).toBeVisible();
    await expect(mainPage(page).getByText(failed)).toHaveCount(0);

    // The row that did not go out is not in this list, so a banner names it.
    await mainPage(page).getByRole('button', { name: 'Bekijk', exact: true }).click();
    await expect(title('Mislukt')).toBeFocused();
    await expect(mainPage(page).getByRole('button', { name: 'Bekijk', exact: true })).toHaveCount(0);

    // One step for each page the reader saw: the address of the menu is not among them.
    await menu(page).getByRole('link', { name: /^Uitgaande post/ }).click();
    await page.goBack();
    await expect(title('Wacht op verzending')).toBeFocused();
    await page.goBack();
    await expect(title('Mislukt')).toBeFocused();
    await page.goBack();
    await expect(title('Notities')).toBeFocused();
  });

  test('een lange link in een wachtend bericht blijft binnen de kaart op /uitgaande-post', async ({
    page,
  }) => {
    await login(page);

    const cardId = await importCard(
      page,
      `e2e-overzicht-long-url-${runId}`,
      `origineel bericht voor de lange-link-test ${runId}`,
    );

    const marker = `voor de details ${runId}`;
    const longUrl = `https://example.org/${'abcdefghij0123456789'.repeat(9)}`;
    const scheduledResp = await page.context().request.post(`/api/cards/${cardId}/scheduled-posts`, {
      data: {
        content: `Zie ${longUrl} ${marker}.`,
        scheduled_at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
        abort_on_thread_change: false,
        mark_card_done_on_send: false,
        file_refs: [],
        sequence: 0,
      },
    });
    expect(scheduledResp.ok()).toBe(true);

    for (const viewport of [
      { width: 1280, height: 900 },
      { width: 390, height: 844 },
    ]) {
      await test.step(`${viewport.width}px breed`, async () => {
        await page.setViewportSize(viewport);
        await page.goto('/uitgaande-post');

        const card = page.locator('nldd-card', { hasText: marker });
        const link = card.locator('a');
        const cutShort = () => link.evaluate((a) => a.scrollWidth - a.clientWidth);
        await expect(link).toBeVisible();

        await expect.poll(() => spill(card)).toEqual([]);
        await expect.poll(cutShort).toBeGreaterThan(0);

        // Opened, the URL wraps instead of being cut off.
        const more = card.getByRole('button', { name: 'Meer lezen' });
        await expect(more).toBeVisible();
        await more.click();
        await expect(card.getByRole('button', { name: 'Inklappen' })).toBeVisible();
        await expect.poll(cutShort).toBe(0);
        await expect.poll(() => link.evaluate((a) => a.getClientRects().length)).toBeGreaterThan(1);
        await expect.poll(() => spill(card)).toEqual([]);
      });
    }
  });

  test('een lange link in een foutmelding breekt af, op /uitgaande-post', async ({
    page,
  }) => {
    await login(page);

    const cardId = await importCard(
      page,
      `e2e-overzicht-long-error-${runId}`,
      `origineel bericht voor de foutmelding-test ${runId}`,
    );

    const marker = `mislukt bericht ${runId}`;
    const scheduledResp = await page.context().request.post(`/api/cards/${cardId}/scheduled-posts`, {
      data: {
        content: marker,
        scheduled_at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
        abort_on_thread_change: false,
        mark_card_done_on_send: false,
        file_refs: [],
        sequence: 0,
      },
    });
    expect(scheduledResp.ok()).toBe(true);

    const detail =
      'HTTP 502 from https://mattermost.example.org/api/v4/posts/ab12cd34ef56gh78ij90kl12mn?include_deleted=false&per_page=200';
    const error =
      'timeout on https://mattermost.example.org/api/v4/channels/ab12cd34ef56gh78ij90kl12mn/posts?since=1730000000000';
    await reportFailed(page, '/api/scheduled-posts', marker, detail, error);

    // A line that cannot wrap is text wider than its own box.
    const clipped = (lines: Locator) =>
      lines.evaluateAll((els) => els.map((el) => el.scrollWidth - el.clientWidth).filter((px) => px > 1));

    for (const viewport of [
      { width: 1280, height: 900 },
      { width: 390, height: 844 },
    ]) {
      await test.step(`${viewport.width}px breed`, async () => {
        await page.setViewportSize(viewport);
        await page.goto('/uitgaande-post/mislukt');

        const card = page.locator('nldd-card', { hasText: marker });
        const rowLines = card.locator('p', { hasText: 'mattermost.example.org' });
        await expect(rowLines).toHaveCount(2);
        await expect.poll(() => clipped(rowLines)).toEqual([]);
      });
    }
  });

  test('de downloadknop van een bijlage in een wachtend bericht downloadt, op /uitgaande-post', async ({
    page,
  }) => {
    await login(page);

    const cardId = await importCard(
      page,
      `e2e-overzicht-attachment-${runId}`,
      `origineel bericht voor de bijlage-test ${runId}`,
      {
        attachments: [
          { id: 'devpdfkaart02', name: 'notulen.pdf', mime_type: 'application/pdf', size: 4096, kind: 'pdf' },
        ],
      },
    );

    const marker = `antwoord bij de bijlage ${runId}`;
    const scheduledResp = await page.context().request.post(`/api/cards/${cardId}/scheduled-posts`, {
      data: {
        content: marker,
        scheduled_at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
        abort_on_thread_change: false,
        mark_card_done_on_send: false,
        file_refs: [],
        sequence: 0,
      },
    });
    expect(scheduledResp.ok()).toBe(true);

    await page.goto('/uitgaande-post');
    const card = page.locator('nldd-card', { hasText: marker });
    await expect(card.getByRole('button', { name: 'notulen.pdf openen' })).toBeVisible();

    // There is no Mattermost to serve the file, and page.route never sees a
    // download, so the URL it starts from is all there is to assert on.
    const download = page.waitForEvent('download');
    await card.getByRole('link', { name: /notulen\.pdf downloaden/ }).click();
    expect((await download).url()).toMatch(/\/api\/mm\/file\/devpdfkaart02\?.*disposition=attachment/);
    // A click on the file card itself opens this window instead.
    await expect(page.locator('nldd-window[accessible-label^="PDF-voorvertoning"]')).toHaveCount(0);
  });
});
