import { expect, test } from './fixtures/stack';
import { login } from './fixtures/login';

/**
 * The document font comes from one `body` rule in base.css, fed by a chain of
 * NLDD custom properties. Break a link in that chain and the whole declaration
 * is dropped at computed-value time, putting the app on the UA default. That
 * failure is invisible to every other gate, so assert the rendered result.
 */
test.describe('Document typography', () => {
  test('body renders in the system sans stack at the content size', async ({ page }) => {
    await page.goto('/inloggen');
    await page.waitForLoadState('networkidle');

    const computed = await page.evaluate(() => {
      const style = getComputedStyle(document.body);
      return {
        fontFamily: style.fontFamily,
        fontSize: style.fontSize,
        lineHeight: style.lineHeight,
      };
    });

    expect(computed.fontFamily).toMatch(/^system-ui/);
    expect(computed.fontSize).toBe('18px');
    expect(computed.lineHeight).toBe('27px');
  });

  test('RijksSans is neither referenced nor shipped', async ({ page }) => {
    await page.goto('/inloggen');
    await page.waitForLoadState('networkidle');

    // The licence restricts RijksSans to Rijksoverheid publications; Waggle is
    // outside that. fontTuningPlugin strips the faces at build time, but that
    // hook does not run under `vite dev`, so check the rendered result instead.
    const fontFamily = await page.evaluate(() => getComputedStyle(document.body).fontFamily);
    expect(fontFamily).not.toContain('RijksSans');

    const families = await page.evaluate(() => {
      const found: string[] = [];
      for (const sheet of document.styleSheets) {
        let rules: CSSRuleList;
        try {
          rules = sheet.cssRules;
        } catch {
          continue;
        }
        for (const rule of rules) {
          if (rule instanceof CSSFontFaceRule) found.push(rule.style.fontFamily);
        }
      }
      return found;
    });

    expect(families.join(' ')).not.toContain('RijksSans');
    // Positive control: without this the assertion above would also pass on a
    // page that loaded no stylesheets at all.
    expect(families.join(' ')).toContain('JetBrains Mono');
  });

  test('text inside a dialog keeps the content colour and the document font', async ({ page }) => {
    await login(page);
    await page.keyboard.press('?');

    const label = page.getByText('Laatste statuswijziging ongedaan maken');
    await expect(label).toBeVisible();

    const [inDialog, onBody] = await Promise.all([
      label.evaluate((el) => {
        const style = getComputedStyle(el);
        return { color: style.color, fontFamily: style.fontFamily, fontSize: style.fontSize };
      }),
      page.evaluate(() => {
        const style = getComputedStyle(document.body);
        return { color: style.color, fontFamily: style.fontFamily, fontSize: style.fontSize };
      }),
    ]);

    // The UA declares `color: CanvasText` on a dialog, which beat the inherited
    // token and put every overlay on pure black/white.
    expect(inDialog).toEqual(onBody);
    expect(inDialog.color).not.toBe('rgb(0, 0, 0)');
  });
});
