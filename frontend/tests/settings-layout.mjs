import { chromium } from '@playwright/test';
const browser = await chromium.launch({ headless: true });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
const page = await ctx.newPage();
page.on('pageerror', (e) => console.log('[err]', e.message));
await ctx.request.post('http://127.0.0.1:8090/api/auth/login', {
  data: { password: 'waggle-preview' },
  headers: { Origin: 'http://localhost:8090' },
});
await page.goto('http://127.0.0.1:8090/settings');
await page.waitForLoadState('networkidle');
await page.waitForTimeout(800);
const sectionWidth = await page.evaluate(() => {
  const sections = Array.from(document.querySelectorAll('nldd-simple-section'));
  return sections.map((s) => ({
    rect: { w: s.getBoundingClientRect().width, h: s.getBoundingClientRect().height },
  }));
});
console.log('sections:', JSON.stringify(sectionWidth, null, 2));
await page.screenshot({ path: '/tmp/settings-wide.png', fullPage: true });
// Mobile
await page.setViewportSize({ width: 600, height: 1000 });
await page.waitForTimeout(400);
await page.screenshot({ path: '/tmp/settings-mobile.png', fullPage: true });
await browser.close();
