import { chromium } from '@playwright/test';
const browser = await chromium.launch({ headless: true });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 1000 } });
const page = await ctx.newPage();
page.on('pageerror', (e) => console.log('[pageerror]', e.message));

await ctx.request.post('http://127.0.0.1:8090/api/auth/login', {
  data: { password: 'waggle-preview' },
  headers: { Origin: 'http://localhost:8090' },
});

for (const route of ['/login', '/', '/settings']) {
  await page.goto(`http://127.0.0.1:8090${route}`);
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(400);
  const title = await page.title();
  const errors = await page.evaluate(() => {
    // Zoek oude btn-classes
    const oldBtns = document.querySelectorAll('.btn, .btn-primary, .btn-secondary, .btn-ghost');
    return {
      oldBtns: oldBtns.length,
      htmlLang: document.documentElement.lang,
    };
  });
  console.log(`${route}: title='${title}', oldBtns=${errors.oldBtns}, lang=${errors.htmlLang}`);
}

// Extensie check
const r = await ctx.request.get('http://127.0.0.1:8090/api/extension/download');
console.log(`/api/extension/download: ${r.status()} (should be 404/405)`);
await browser.close();
