import { chromium } from '@playwright/test';
const browser = await chromium.launch({ headless: true });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 1100 } });
const page = await ctx.newPage();
await ctx.request.post('http://127.0.0.1:8090/api/auth/login', {
  data: { password: 'waggle-preview' },
  headers: { Origin: 'http://localhost:8090' },
});
await page.goto('http://127.0.0.1:8090/settings');
await page.waitForLoadState('networkidle');
await page.waitForTimeout(500);

const widths = await page.evaluate(() => {
  // Vind 'Gekoppelde accounts' sectie en 'Voorkeuren' sectie
  const findSection = (heading) => {
    const h = Array.from(document.querySelectorAll('h2')).find((el) => el.textContent?.includes(heading));
    if (!h) return null;
    // walk up tot we de simple-section vinden
    let el = h.closest('nldd-simple-section');
    if (!el) return null;
    return {
      sectionWidth: el.getBoundingClientRect().width,
      sectionContentWidth: el.shadowRoot?.querySelector('.section')?.getBoundingClientRect().width,
    };
  };
  const accSect = findSection('Gekoppelde accounts');
  const prefSect = findSection('Voorkeuren');

  // Vind de panels (de witte cards binnenin)
  const accPanels = Array.from(document.querySelectorAll('h3')).filter((h) => h.textContent === 'Mattermost');
  const prefPanels = Array.from(document.querySelectorAll('div')).filter((d) => Array.from(d.querySelectorAll('select')).length === 2);

  return {
    accountSection: accSect,
    voorkeurenSection: prefSect,
    accPanels: accPanels.map((h) => {
      const panel = h.closest('div');
      return panel ? { tag: panel.className, w: panel.getBoundingClientRect().width } : null;
    }),
    prefPanels: prefPanels.slice(0, 1).map((p) => ({ class: p.className, w: p.getBoundingClientRect().width })),
  };
});
console.log(JSON.stringify(widths, null, 2));
await page.screenshot({ path: '/tmp/settings-width.png', fullPage: true });
await browser.close();
