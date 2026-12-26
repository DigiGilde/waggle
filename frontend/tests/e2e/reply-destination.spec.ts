/**
 * E2E for the reply destination: the chevron next to "Verzend" offers a choice
 * between the thread of the saved message and the card's channel, the primary
 * button relabels, the choice reaches the wire, and it resets per compose.
 *
 * The e2e backend has no Mattermost account, so the card arrives through the
 * import wizard and the reply endpoint is stubbed to capture the payload.
 *
 * The card content is deliberately NOT stubbed: with no Mattermost to ask, the
 * channel's display name never arrives and the destination option has to name
 * the channel from the card's own slug ("In kanaal town-square").
 */
import { expect, test } from './fixtures/stack';
import type { Page } from '@playwright/test';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { findCardIdBySourceId, login } from './fixtures/login';

// The planning presets depend on the clock ("Vandaag 08:00" only before 08:00,
// no "Maandag 08:00" on a Sunday), so the planning tests pin it. UTC on both
// sides keeps the dates computed here equal to the page's.
test.use({ timezoneId: 'UTC' });

/** The coming Wednesday at `hour`:00 UTC, as the page's clock from now on. */
async function pinClockToWednesday(page: Page, hour: number): Promise<Date> {
  const now = new Date();
  const days = (3 - now.getUTCDay() + 7) % 7 || 7;
  const time = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + days, hour),
  );
  await page.clock.install({ time });
  return time;
}

/** Import a one-card bundle and open its card, so the reply composer is live. */
async function seedCardAndOpenComposer(page: Page, tag: string) {
  const sourceId = `e2e-src-${tag}-` + process.pid;
  const now = new Date().toISOString();
  const bundle = {
    format_version: 1,
    exported_at: now,
    encrypted: false,
    data: {
      cards: [
        {
          id: crypto.randomUUID(),
          source: 'mattermost',
          source_id: sourceId,
          track: 'reading_list',
          started_at: null,
          completed_at: null,
          position: 100,
          bubble_up_at: null,
          viewed_at: null,
          source_data: {
            post_id: `e2e-post-${tag}-` + process.pid,
            channel_id: 'ch1',
            channel_name: 'town-square',
            permalink: 'https://example.com/team1/pl/post-destination',
            thread_root_id: null,
          },
          notes: '',
          created_at: now,
          updated_at: now,
        },
      ],
      settings: {
        sync_interval_seconds: 300,
        theme: 'system',
        open_links_in_desktop_app: false,
      },
    },
  };

  const tmpFile = path.join(os.tmpdir(), `waggle-e2e-${tag}-${process.pid}.json`);
  await fs.writeFile(tmpFile, JSON.stringify(bundle));
  try {
    await page.goto('/instellingen');
    await page.getByRole('heading', { name: 'Mijn data' }).scrollIntoViewIfNeeded();
    await page.getByLabel('Exportbestand', { exact: true }).setInputFiles(tmpFile);
    await page.getByRole('radio', { name: /samenvoegen/i }).check();
    await page.getByRole('button', { name: /start import/i }).first().click();
    await expect(
      page.getByRole('status').filter({ hasText: /voorvertoning geladen/i }),
    ).toBeVisible({ timeout: 30_000 });
    await page.getByRole('button', { name: /importeer/i }).click();
    await expect(
      page.getByRole('status').filter({ hasText: /import voltooid/i }),
    ).toBeVisible({ timeout: 30_000 });
  } finally {
    await fs.unlink(tmpFile).catch(() => undefined);
  }

  const dbCardId = await findCardIdBySourceId(page.context().request, sourceId);
  await page.goto('/leeslijst');
  const card = page.locator(`nldd-card[data-card-id="${dbCardId}"]`);
  await expect(card).toBeVisible();
  await card.click();

  const dialog = page.locator('nldd-window');
  await expect(dialog).toBeVisible();
  return dialog;
}

test('the destination can be reached and picked with the keyboard alone', async ({ page }) => {
  // The check() below in the other test is a synthesized click: it would pass
  // with the radios entirely unreachable by keyboard (WCAG 2.1.1). This one
  // uses real key presses, and nothing else.
  await login(page);

  let sentDestination: string | undefined;
  let sentCount = 0;
  await page.route('**/api/cards/*/reply', async (route) => {
    const body = route.request().postDataJSON() as { destination?: string };
    sentDestination = body.destination;
    sentCount += 1;
    await route.fulfill({ json: { post_id: 'e2e-post-reply-kb', created_at: Date.now() } });
  });

  const dialog = await seedCardAndOpenComposer(page, 'keyboard');
  const editor = dialog.locator('waggle-text-editor[accessible-label="Antwoord"]');

  await editor.locator('.cm-content').click();
  await page.keyboard.type('met het toetsenbord');

  // Ctrl/Cmd+Shift+Enter opens the same panel the chevron does.
  await page.keyboard.press('ControlOrMeta+Shift+Enter');
  const panel = page.getByRole('dialog', { name: 'Bestemming en planning' });
  await expect(panel).toBeVisible();

  const threadOption = panel.getByRole('radio', { name: 'In de thread' });
  const channelOption = panel.getByRole('radio', { name: 'In kanaal town-square' });

  // A radio group puts only the checked radio in the tab order, and arrow keys
  // are the only native way to move and select within it.
  await page.keyboard.press('Tab');
  await expect(threadOption).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(channelOption).toBeChecked();
  await expect(channelOption).toBeFocused();

  // Tab goes round inside the panel, past the checked radio and the list.
  await page.keyboard.press('Shift+Tab');
  await expect(panel.locator('nldd-list').getByRole('button').first()).toBeFocused();
  await page.keyboard.press('End');
  await expect(panel.getByRole('button', { name: 'Zelf kiezen…' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(channelOption).toBeFocused();

  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  await expect(editor.locator('.cm-content')).toBeFocused();

  const channelPrimary = dialog.getByRole('button', { name: 'Verzend in kanaal' });
  await expect(channelPrimary).toBeVisible();
  await channelPrimary.click();

  await expect.poll(() => sentCount, { timeout: 15_000 }).toBe(1);
  expect(sentDestination).toBe('channel');
});

test('a reply can be aimed at the channel, and the choice resets per compose', async ({
  page,
}) => {
  await login(page);

  let sentDestination: string | undefined;
  let sentCount = 0;
  await page.route('**/api/cards/*/reply', async (route) => {
    const body = route.request().postDataJSON() as { destination?: string };
    sentDestination = body.destination;
    sentCount += 1;
    await route.fulfill({ json: { post_id: 'e2e-post-reply', created_at: Date.now() } });
  });

  const dialog = await seedCardAndOpenComposer(page, 'destination');
  const editor = dialog.locator('waggle-text-editor[accessible-label="Antwoord"]');
  const primary = dialog.getByRole('button', { name: 'Verzend', exact: true });
  const chevron = dialog.getByRole('button', { name: 'Bestemming en planning' });

  // The chevron needs text before it opens ("Schrijf eerst een bericht").
  await editor.locator('.cm-content').click();
  await page.keyboard.type('nieuw onderwerp');
  await expect(primary).toBeVisible();

  await chevron.click();
  const panel = page.getByRole('dialog', { name: 'Bestemming en planning' });
  await expect(panel).toBeVisible();

  const threadOption = panel.getByRole('radio', { name: 'In de thread' });
  const channelOption = panel.getByRole('radio', { name: 'In kanaal town-square' });
  await expect(threadOption).toBeChecked();
  await expect(channelOption).toBeEnabled();
  // One panel: the scheduling presets sit under the destination, no step in
  // between.
  await expect(panel.getByRole('button', { name: 'Zelf kiezen…' })).toBeVisible();

  await channelOption.check();
  // Escape closes the panel only: the card modal is a native <dialog>, whose
  // close request survives stopPropagation. A point-in-time snapshot, not
  // toBeVisible: that matcher polls, so a modal closing a moment later would
  // still pass.
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  expect(await dialog.isVisible()).toBe(true);

  // The primary button carries the choice, so "Verzend" alone is gone.
  await expect(dialog.getByRole('button', { name: 'Verzend in kanaal' })).toBeVisible();
  await expect(primary).toHaveCount(0);

  await dialog.getByRole('button', { name: 'Verzend in kanaal' }).click();
  await expect.poll(() => sentCount, { timeout: 15_000 }).toBe(1);
  expect(sentDestination).toBe('channel');

  // A new compose starts back on the thread: posting to a channel by accident
  // is louder than posting to a thread by accident.
  await dialog
    .getByRole('button', { name: 'Zojuist verzonden, start een nieuw antwoord' })
    .click();
  await editor.locator('.cm-content').click();
  await page.keyboard.type('en nog iets');
  await expect(primary).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Verzend in kanaal' })).toHaveCount(0);

  await primary.click();
  await expect.poll(() => sentCount, { timeout: 15_000 }).toBe(2);
  expect(sentDestination).toBe('thread');
});

test('a typed date the field rejects shows why, and cannot be planned', async ({ page }) => {
  // The unit test stubs the field; only a real nldd-date-field proves its
  // ElementInternals carry the message the popover shows.
  await pinClockToWednesday(page, 12);
  await login(page);
  const dialog = await seedCardAndOpenComposer(page, 'date-validity');
  await dialog.locator('waggle-text-editor[accessible-label="Antwoord"] .cm-content').click();
  await page.keyboard.type('later');
  await dialog.getByRole('button', { name: 'Bestemming en planning' }).click();
  const panel = page.getByRole('dialog', { name: 'Bestemming en planning' });
  await panel.getByRole('button', { name: 'Zelf kiezen…' }).click();

  const dateField = panel.locator('nldd-date-field');
  const input = dateField.locator('input').first();
  const plan = panel.getByRole('button', { name: /^Klaarzetten/ });

  await input.fill('blabla');
  await input.press('Tab');
  await expect(dateField).toHaveAttribute('invalid', '');
  await expect(input).toHaveAttribute('aria-invalid', 'true');
  await expect(panel.getByText('Een datum als dd-mm-jjjj')).toBeVisible();
  await expect(plan).toBeDisabled();

  await input.fill('01-01-2020');
  await input.press('Tab');
  await expect(panel.getByText(/Een datum vanaf \d{2}-\d{2}-\d{4}/)).toBeVisible();
  await expect(plan).toBeDisabled();

  await input.fill('31-12-2099');
  await input.press('Tab');
  await expect(dateField).not.toHaveAttribute('invalid');
  await expect(panel.getByText(/Een datum (als|vanaf)/)).toHaveCount(0);
  await expect(plan).toBeEnabled();
});

test('Tab stays in the panel, and a typed date survives closing it but starts over for the next reply', async ({
  page,
}) => {
  await login(page);
  await page.route('**/api/cards/*/reply', (route) =>
    route.fulfill({ json: { post_id: 'e2e-post-reply-kept', created_at: Date.now() } }));
  const dialog = await seedCardAndOpenComposer(page, 'kept-date');
  const content = dialog.locator('waggle-text-editor[accessible-label="Antwoord"] .cm-content');
  await content.click();
  await page.keyboard.type('later');
  const chevron = dialog.getByRole('button', { name: 'Bestemming en planning' });
  const panel = page.getByRole('dialog', { name: 'Bestemming en planning' });
  const dateInput = panel.locator('nldd-date-field').locator('input').first();
  const openFields = async () => {
    await chevron.click();
    await panel.getByRole('button', { name: 'Zelf kiezen…' }).click();
    await expect(dateInput).toBeVisible();
  };

  await openFields();
  await dateInput.fill('31-12-2099');
  await dateInput.press('Tab');
  const plan = panel.getByRole('button', { name: /^Klaarzetten/ });
  await plan.focus();
  await page.keyboard.press('Tab');
  await expect(panel.getByRole('radio', { name: 'In de thread' })).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(plan).toBeFocused();

  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  await expect(chevron).toBeFocused();

  await openFields();
  await expect(dateInput).toHaveValue('31-12-2099');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();

  await dialog.getByRole('button', { name: 'Verzend', exact: true }).click();
  await dialog
    .getByRole('button', { name: 'Zojuist verzonden, start een nieuw antwoord' })
    .click();
  await content.click();
  await page.keyboard.type('nog iets');
  await openFields();
  await expect(dateInput).not.toHaveValue('31-12-2099');
});

test('a time already past today shows why, also when today is picked second', async ({ page }) => {
  const today = await pinClockToWednesday(page, 12);
  await login(page);
  const dialog = await seedCardAndOpenComposer(page, 'past-time');
  await dialog.locator('waggle-text-editor[accessible-label="Antwoord"] .cm-content').click();
  await page.keyboard.type('later');
  await dialog.getByRole('button', { name: 'Bestemming en planning' }).click();
  const panel = page.getByRole('dialog', { name: 'Bestemming en planning' });
  await panel.getByRole('button', { name: 'Zelf kiezen…' }).click();

  const timeField = panel.locator('nldd-time-field');
  const timeInput = timeField.locator('input').first();
  const dateInput = panel.locator('nldd-date-field').locator('input').first();
  const plan = panel.getByRole('button', { name: /^Klaarzetten/ });
  const ddmmyyyy = (d: Date) =>
    [d.getUTCDate(), d.getUTCMonth() + 1].map((n) => String(n).padStart(2, '0')).join('-') +
    `-${d.getUTCFullYear()}`;
  const tomorrow = new Date(today.getTime() + 24 * 60 * 60 * 1000);

  // 00:00 today is always behind us; the default date is tomorrow.
  await timeInput.fill('00:00');
  await timeInput.press('Tab');
  await expect(plan).toBeEnabled();

  await dateInput.fill(ddmmyyyy(today));
  await dateInput.press('Tab');
  await expect(timeField).toHaveAttribute('invalid', '');
  await expect(timeInput).toHaveAttribute('aria-invalid', 'true');
  await expect(panel.getByText(/Vul een tijd in vanaf \d{2}:\d{2}/)).toBeVisible();
  await expect(plan).toBeDisabled();

  await dateInput.fill(ddmmyyyy(tomorrow));
  await dateInput.press('Tab');
  await expect(timeField).not.toHaveAttribute('invalid');
  await expect(panel.getByText(/Vul een tijd in/)).toHaveCount(0);
  await expect(plan).toBeEnabled();
});

test('a panel too tall for the window keeps its scroll, so "Zelf kiezen…" stays reachable', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 400 });
  await pinClockToWednesday(page, 7);
  await login(page);
  const dialog = await seedCardAndOpenComposer(page, 'early-morning');
  await dialog.locator('waggle-text-editor[accessible-label="Antwoord"] .cm-content').click();
  await page.keyboard.type('later');
  await dialog.getByRole('button', { name: 'Bestemming en planning' }).click();
  const panel = page.getByRole('dialog', { name: 'Bestemming en planning' });
  await expect(panel.getByRole('button', { name: 'Vandaag 08:00' })).toBeVisible();

  const scroll = await panel.evaluate(async (host: HTMLElement) => {
    const el = host.shadowRoot!.querySelector('.popover__scroller')!;
    el.scrollTop = el.scrollHeight;
    const set = el.scrollTop;
    // A listener that reset this would run on the next frame.
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return { set, after: el.scrollTop };
  });
  expect(scroll.set, 'the panel fits, so this test proves nothing').toBeGreaterThan(0);
  expect(scroll.after).toBe(scroll.set);

  await panel.getByRole('button', { name: 'Zelf kiezen…' }).click();
  await expect(panel.locator('nldd-date-field')).toBeVisible();
});
