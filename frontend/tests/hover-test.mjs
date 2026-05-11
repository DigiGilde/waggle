import { chromium } from '@playwright/test';
const browser = await chromium.launch({ headless: true });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
const page = await ctx.newPage();
await ctx.request.post('http://127.0.0.1:8090/api/auth/login', {
  data: { password: 'waggle-preview' },
  headers: { Origin: 'http://localhost:8090' },
});
await page.goto('http://127.0.0.1:8090/settings');
await page.waitForLoadState('networkidle');

// Zoek primary button "Opslaan" in Voorkeuren
await page.evaluate(() => {
  const btns = Array.from(document.querySelectorAll('nldd-button'));
  const opslaan = btns.find((b) => b.text === 'Opslaan' && !b.disabled);
  opslaan?.setAttribute('data-test', 'opslaan');
});
const btn = page.locator('nldd-button[data-test="opslaan"]');
const beforeBg = await btn.evaluate((el) => {
  const inner = el.shadowRoot?.querySelector('.button');
  return inner ? getComputedStyle(inner).backgroundColor : 'nothing';
});
console.log('before hover:', beforeBg);

await btn.hover();
await page.waitForTimeout(300);

const afterBg = await btn.evaluate((el) => {
  const inner = el.shadowRoot?.querySelector('.button');
  return inner ? getComputedStyle(inner).backgroundColor : 'nothing';
});
console.log('after hover:', afterBg);
console.log('changed:', beforeBg !== afterBg);
await browser.close();
