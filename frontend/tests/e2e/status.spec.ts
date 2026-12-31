/**
 * E2E for the Status page: plan a status and take it away again. The status
 * endpoints are stubbed, the e2e stack has no Mattermost account.
 */
import { login } from './fixtures/login';
import { expect, test } from './fixtures/stack';

const accountId = 'a1';

test('a status is planned with an emoji, a text, a begin and an end, and can be removed', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));

  let planned: Record<string, unknown>[] = [];
  let sent: Record<string, unknown> | null = null;
  await page.route('**/api/accounts', (route) =>
    route.fulfill({
      json: {
        accounts: [
          {
            id: accountId,
            provider: 'mattermost',
            label: 'Rijksoverheid',
            base_url: 'https://mm.example.com',
            connected: true,
            status: 'ok',
            status_detail: null,
            username: 'sam',
            last_verified_at: new Date().toISOString(),
          },
        ],
      },
    }),
  );
  await page.route('**/api/custom-status', (route) =>
    route.fulfill({
      json: {
        items: [{ account_id: accountId, status: null, planned_status_id: null, problem: null }],
      },
    }),
  );
  await page.route('**/api/planned-statuses', (route) => {
    if (route.request().method() === 'POST') {
      sent = route.request().postDataJSON() as Record<string, unknown>;
      planned = [
        {
          ...sent,
          id: 'p1',
          account_id: accountId,
          state: 'scheduled',
          failure_detail: null,
          waiting_for: null,
        },
      ];
    }
    return route.fulfill({ json: { items: planned } });
  });
  await page.route('**/api/planned-statuses/p1', (route) => {
    planned = [];
    return route.fulfill({ status: 204 });
  });

  await login(page);
  await page.goto('/status');
  await expect(page.getByText('Je hebt geen statussen gepland.')).toBeVisible();

  await page.getByRole('button', { name: 'Status plannen' }).click();
  const dialog = page.getByRole('dialog', { name: 'Status plannen' });
  // The <dialog> is in a shadow root, so its slotted content hangs under the host.
  const content = page.locator('nldd-window');
  const emoji = content.getByRole('button', { name: /^Emoji kiezen/ });
  const tooltip = page.locator('.tooltip__text').filter({ visible: true });
  await emoji.hover();
  await expect(tooltip).toHaveText('Emoji kiezen');
  const height = (await dialog.boundingBox())!.height;
  await emoji.click();
  // Over the form, which stays as it was. Escape closes only the picker.
  await expect(page.getByLabel('Zoek emoji')).toBeFocused();
  expect((await dialog.boundingBox())!.height).toBe(height);
  await page.keyboard.press('Escape');
  await expect(page.getByLabel('Zoek emoji')).toBeHidden();
  await expect(dialog).toBeVisible();
  await emoji.click();
  await page.getByLabel('Zoek emoji').fill('beach');
  await page.getByRole('option').first().click();
  await expect(emoji).toBeFocused();
  // Longer than the tooltip takes to come up.
  await page.waitForTimeout(1000);
  await expect(tooltip).toHaveCount(0);
  await content.getByRole('textbox', { name: 'Tekst' }).fill('Vrij');
  await page.getByRole('checkbox', { name: 'Ook een tijd kiezen' }).click();
  await expect(page.getByRole('textbox', { name: /Begintijd/ })).toBeVisible();
  await page.getByRole('checkbox', { name: 'Ook een tijd kiezen' }).click();
  // The real field reads what is typed, and refuses what is no date.
  const [from, to] = [0, 1].map((i) => page.locator('nldd-date-field').getByRole('textbox').nth(i));
  await from.fill('24-12-2090');
  await to.fill('straks');
  await page.getByRole('button', { name: 'Plannen', exact: true }).click();
  await expect(page.getByText('Controleer de datum')).toBeVisible();
  expect(sent).toBeNull();
  await to.fill('3-1-2091');
  await to.press('Tab');
  // One day in the calendar moves the begin, a second one ends the period.
  await page.locator('nldd-date-field').getByRole('button').click();
  await page.getByRole('gridcell', { name: /26 december/ }).click();
  await expect(from).toHaveValue('26-12-2090');
  await expect(to).toHaveValue('');
  await page.getByRole('gridcell', { name: /30 december/ }).click();
  await expect(to).toHaveValue('30-12-2090');
  // Without an end only the begin is left, and the end comes back.
  const noEnd = page.getByRole('checkbox', { name: 'Geen einde' });
  await noEnd.click();
  await expect(from).toHaveValue('26-12-2090');
  await expect(to).toBeHidden();
  await noEnd.click();
  await expect(from).toHaveValue('26-12-2090');
  await expect(to).toHaveValue('30-12-2090');
  // Typed, and clicked right away: the form may not move from under the mouse.
  await to.fill('30-12-2090');
  const plan = (await page.getByRole('button', { name: 'Plannen', exact: true }).boundingBox())!;
  await page.mouse.move(plan.x + plan.width / 2, plan.y + plan.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(300);
  await page.mouse.up();

  const remove = page.getByRole('button', { name: 'Verwijderen: Vrij' });
  await expect(remove).toBeVisible();
  expect(sent).toMatchObject({ account_ids: [accountId], text: 'Vrij' });
  const { starts_at, ends_at } = sent as unknown as { starts_at: string; ends_at: string };
  // The last day counts in, in the browser's own time zone.
  const local = (iso: string) => page.evaluate((v) => new Date(v).toString().slice(4, 21), iso);
  expect(await local(starts_at)).toBe('Dec 26 2090 00:00');
  expect(await local(ends_at)).toBe('Dec 31 2090 00:00');
  await expect(page.getByText('tot en met za 30 dec 2090')).toBeVisible();

  await remove.click();
  await expect(page.getByText('Je hebt geen statussen gepland.')).toBeVisible();

  // Under "Nu" the form is on the page, without a begin to choose.
  await expect(page.locator('nldd-date-field')).toHaveCount(0);
  await page.getByRole('textbox', { name: 'Tekst' }).fill('Lunch');
  await page.getByRole('radio', { name: 'Datum' }).check({ force: true });
  await expect(page.locator('nldd-date-field').getByRole('textbox')).toHaveCount(1);
  await page.getByRole('radio', { name: 'Vandaag' }).check({ force: true });
  await page.getByRole('button', { name: 'Status instellen', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Tekst' })).toHaveValue('');
  expect(sent).toMatchObject({ text: 'Lunch', starts_at: null });
  expect((sent as unknown as { ends_at: string | null }).ends_at).not.toBeNull();
  expect(errors).toEqual([]);
});
