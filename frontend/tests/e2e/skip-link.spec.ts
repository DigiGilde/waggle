import { expect, test } from './fixtures/stack';
import { login } from './fixtures/login';

/**
 * WCAG 2.2 SC 2.4.1 (Bypass Blocks): TopNav repeats on every authenticated
 * route, so a keyboard user must be able to jump past it to the content.
 *
 * nldd-skip-link renders its control in the shadow root, hidden at opacity 0
 * until it holds focus. Without href it focuses its own nextElementSibling,
 * which is why <main> has to stay directly after the wrapper.
 */

// /welkom is left out on purpose: it renders nldd-page, whose <main> lives in
// the component's shadow root, so the wrapper's next sibling is the slotted
// content instead.
const ROUTES = [
  '/',
  '/leeslijst',
  '/concept-berichten',
  '/uitgaande-post',
  '/notities',
  '/status',
  '/instellingen',
  '/nieuw-in-waggle',
  '/voorwaarden',
];

test.describe('skip link', () => {
  test('tabbing reveals the skip link and Enter moves focus into main', async ({ page }) => {
    await login(page);
    await page.goto('/nog-te-doen');

    await page.locator('main').waitFor();

    const control = page.locator('nldd-skip-link').first();
    // Something above the nav could contribute a stop, so do not require the
    // skip link to be the very first one - only that it comes before the nav.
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

    const landedOnMain = await page.evaluate(() => document.activeElement?.tagName);
    expect(landedOnMain).toBe('MAIN');
  });

  test('every route with a nav puts main straight after the skip link', async ({ page }) => {
    await login(page);

    for (const route of ROUTES) {
      await page.goto(route);
      await page.locator('main').waitFor();
      const nextTag = await page.evaluate(
        () => document.querySelector('nldd-skip-link')?.nextElementSibling?.tagName,
      );
      expect(nextTag, `route ${route}`).toBe('MAIN');
    }
  });
});
