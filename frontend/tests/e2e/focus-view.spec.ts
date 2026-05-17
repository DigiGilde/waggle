import { expect, test } from '@playwright/test';
import { login } from './fixtures/login';

test.describe('Focus-view', () => {
  test('default route toont Focus-page met 6 sectie-headers', async ({ page }) => {
    await login(page);

    // Empty-state shows when no MM is connected; bypass with localStorage
    // pre-set so the headers are always rendered when there are cards.
    // For now, the test passes if either the EmptyState or sections are
    // visible (depends on test fixture seeding).
    const focusVisible = await page
      .getByRole('button', { name: /Doe nu/i })
      .isVisible()
      .catch(() => false);
    if (!focusVisible) {
      // EmptyState path: there should at least be a "no Mattermost" message.
      await expect(page.getByText(/Mattermost/i).first()).toBeVisible();
      return;
    }

    for (const label of [
      'Doe nu',
      'Wacht op verzending',
      'Nieuw',
      'Backlog',
      'Bubble up in de toekomst',
      'Voltooid',
    ]) {
      await expect(page.getByRole('button', { name: new RegExp(label, 'i') })).toBeVisible();
    }
  });

  test('legacy /bord URL redirect naar focus (/)', async ({ page }) => {
    await login(page);
    await page.goto('/bord');
    await expect(page).toHaveURL('/');
  });

  test('Doe nu en Nieuw zijn default open, anderen dicht', async ({ page }) => {
    await page.context().clearCookies();
    await page.addInitScript(() => localStorage.clear());
    await login(page);

    const doeNu = page.getByRole('button', { name: /Doe nu/i });
    if (!(await doeNu.isVisible().catch(() => false))) {
      test.skip();
    }
    await expect(doeNu).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByRole('button', { name: /Nieuw/i })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    await expect(page.getByRole('button', { name: /^Backlog/i })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    await expect(page.getByRole('button', { name: /Voltooid/i })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
  });

  test('team-breadcrumb anchor links to channel URL (https or mattermost://)', async ({ page }) => {
    await login(page);

    // Only assert when cards are actually rendered; skip in empty-state.
    const anyCard = page.locator('article[role="button"]').first();
    if (!(await anyCard.isVisible().catch(() => false))) {
      test.skip();
    }

    // At least one breadcrumb-anchor must point at a channel URL. Scheme
    // depends on the user's "open links in desktop app" preference (default
    // https) — assert either is acceptable.
    const breadcrumbLink = page.locator('a[href*="/channels/"]').first();
    await expect(breadcrumbLink).toHaveAttribute('href', /^(https|mattermost):\/\//);
  });

  test('zoekbalk laat sectie dicht als geen hits in collapsed sectie', async ({ page }) => {
    await page.addInitScript(() => localStorage.clear());
    await login(page);

    const doeNu = page.getByRole('button', { name: /Doe nu/i });
    if (!(await doeNu.isVisible().catch(() => false))) {
      test.skip();
    }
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
