import { expect, test } from './fixtures/stack';
import { login } from './fixtures/login';

/**
 * axe-core check for the landmark rules: every route needs one <main>, and all
 * content has to sit inside a landmark. Both fired app-wide before the skip
 * link went in.
 *
 * page-has-heading-one joined RULES when Inbox, Leeslijst and Instellingen
 * got their visible page titles (2026-08-10); all nine routes carry one h1.
 *
 * axe is injected with addInitScript, not addScriptTag: the app's CSP is
 * script-src 'self' and blocks an injected inline <script> (see csp-strict.spec.ts).
 */

const RULES = ['landmark-one-main', 'region', 'page-has-heading-one'];

const ROUTES = [
  '/',
  '/leeslijst',
  '/concept-berichten',
  '/uitgaande-post',
  '/notities',
  '/instellingen',
  '/voorwaarden',
  '/inloggen',
  '/account-verwijderd',
];

test('every route has a main landmark and no content outside one', async ({ page }) => {
  await login(page);
  await page.addInitScript({ path: 'node_modules/axe-core/axe.min.js' });

  for (const route of ROUTES) {
    await page.goto(route);
    // Routes are lazy-loaded; scanning too early reports a missing <main> that
    // is merely not rendered yet.
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(300);

    const violations = await page.evaluate(async (rules) => {
      const runner = (window as unknown as {
        axe: { run: (ctx: object, opts: object) => Promise<{ violations: { id: string; nodes: unknown[] }[] }> };
      }).axe;
      // nldd-tooltip parks its aria-describedby target as a visually-hidden span on
      // document.body, one per instance, outside every landmark. That is a
      // description belonging to a control inside the page, not content of its own,
      // so excluding it keeps this rule about what the rule is for.
      const result = await runner.run({
        include: ['html'],
        exclude: ['[id^="nldd-tooltip-"]'],
      }, {
        runOnly: { type: 'rule', values: rules },
        resultTypes: ['violations'],
      });
      return result.violations.map((v) => `${v.id} x${v.nodes.length}`);
    }, RULES);

    expect(violations, `route ${route}`).toEqual([]);
  }
});
