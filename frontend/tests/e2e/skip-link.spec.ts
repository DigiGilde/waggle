import { expect, test } from './fixtures/stack';
import { login } from './fixtures/login';

/**
 * WCAG 2.2 SC 2.4.1 (Bypass Blocks): the menu repeats on every authenticated
 * route, so a keyboard user must be able to jump past it to the content.
 *
 * nldd-skip-link renders its control in the shadow root, hidden at opacity 0
 * until it holds focus. MenuLayout sends it to the content of the page, which
 * nldd-page slots into its own <main>.
 */

const inMain = () => {
  const el = document.activeElement;
  return el !== document.body && el?.assignedSlot?.closest('main') != null;
};

/** After the bar of the panel or page that the address stands for. */
const inContent = () => {
  const page = document.getElementById('page-title')?.closest('nldd-page');
  return page != null && document.activeElement === page.querySelector(':scope > :not([slot])');
};

const ROUTES = [
  '/',
  '/meelezen',
  '/leeslijst',
  '/kanalen',
  '/concept-berichten',
  '/uitgaande-post',
  '/notities',
  '/status',
  '/instellingen',
  '/zoeken',
  '/nieuw-in-waggle',
  '/voorwaarden',
];

test.describe('skip link', () => {
  test('tabbing reveals the skip link and Enter moves focus into main', async ({ page }) => {
    await login(page);
    await page.goto('/nog-te-doen');

    await page.locator('main').waitFor();

    const control = page.locator('nldd-skip-link').first();
    // Something above the menu could contribute a stop, so do not require the
    // skip link to be the very first one - only that it comes before the menu.
    let stops = 0;
    while (stops < 3) {
      await page.keyboard.press('Tab');
      stops += 1;
      const onSkipLink = await control.evaluate(
        (el) => el.shadowRoot?.activeElement?.tagName === 'BUTTON',
      );
      if (onSkipLink) break;
    }
    expect(stops).toBeLessThan(3);

    const state = await control.evaluate((el) => {
      const button = el.shadowRoot?.querySelector('button');
      const panel = el.shadowRoot?.querySelector('.skip-link');
      return {
        text: button?.textContent?.trim(),
        focused: el.shadowRoot?.activeElement === button,
        opacity: panel ? getComputedStyle(panel).opacity : null,
      };
    });

    expect(state.focused).toBe(true);
    expect(state.text).toBe('Direct naar de inhoud');
    // Visible only while focused - the reveal is what makes it usable.
    expect(state.opacity).toBe('1');

    await page.keyboard.press('Enter');

    expect(await page.evaluate(inMain)).toBe(true);
  });

  test('every route with a menu has content for the skip link', async ({ page }) => {
    await login(page);

    for (const route of ROUTES) {
      await page.goto(route);
      await page.locator('main').waitFor();
      await page.locator('nldd-skip-link').locator('button').first().press('Enter');
      expect(await page.evaluate(inContent), `route ${route}`).toBe(true);
    }
  });
});
