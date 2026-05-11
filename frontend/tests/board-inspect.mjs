import { chromium } from '@playwright/test';
const browser = await chromium.launch({ headless: true });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
const page = await ctx.newPage();
await ctx.request.post('http://127.0.0.1:8090/api/auth/login', {
  data: { password: 'waggle-preview' },
  headers: { Origin: 'http://localhost:8090' },
});
// Ga naar hoofdpagina (zonder accounts → empty-state)
await page.goto('http://127.0.0.1:8090/');
await page.waitForLoadState('networkidle');
await page.waitForTimeout(500);
await page.screenshot({ path: '/tmp/board-empty.png', fullPage: true });
// Verzamel alle subtitles + computed colors
const subtitles = await page.evaluate(() => {
  const all = Array.from(document.querySelectorAll('p,h2,h3')).filter((el) => {
    const cs = getComputedStyle(el).color;
    return cs.includes('0.6 0.037 253.4') || cs.includes('oklch'); // muted
  });
  return all.slice(0, 6).map((el) => ({
    tag: el.tagName,
    class: el.className,
    text: el.textContent?.slice(0, 80),
    color: getComputedStyle(el).color,
    fontSize: getComputedStyle(el).fontSize,
  }));
});
console.log(JSON.stringify(subtitles, null, 2));
await browser.close();
