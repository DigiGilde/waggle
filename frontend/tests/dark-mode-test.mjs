import { chromium } from '@playwright/test';

const browser = await chromium.launch({ headless: true });
const ctx = await browser.newContext({
  viewport: { width: 1280, height: 900 },
  colorScheme: 'dark',
});
const page = await ctx.newPage();
await ctx.request.post('http://127.0.0.1:8090/api/auth/login', {
  data: { password: 'waggle-preview' },
  headers: { Origin: 'http://localhost:8090' },
});
await page.goto('http://127.0.0.1:8090/settings');
await page.waitForLoadState('networkidle');
await page.waitForTimeout(500);

const info = await page.evaluate(() => {
  const html = document.documentElement;
  const body = document.body;
  return {
    htmlDataTheme: html.getAttribute('data-theme'),
    htmlColorScheme: html.style.colorScheme,
    htmlComputedCS: getComputedStyle(html).colorScheme,
    bodyBg: getComputedStyle(body).backgroundColor,
    bodyColor: getComputedStyle(body).color,
  };
});
console.log('dark mode systeem:', JSON.stringify(info, null, 2));

// Forceer dark mode via thema
await page.evaluate(async () => {
  const settings = await fetch('/api/settings', { method: 'PUT', headers: {'Content-Type':'application/json'}, body: JSON.stringify({theme: 'dark'}), credentials:'include' });
  return settings.status;
});

// Reload so the theme-store picks up
await page.reload();
await page.waitForTimeout(1000);

const afterDark = await page.evaluate(() => ({
  htmlDataTheme: document.documentElement.getAttribute('data-theme'),
  htmlColorScheme: document.documentElement.style.colorScheme,
  bodyBg: getComputedStyle(document.body).backgroundColor,
}));
console.log('dark mode via theme-setting:', JSON.stringify(afterDark, null, 2));

await page.screenshot({ path: '/tmp/dark-mode.png', fullPage: true });
await browser.close();
