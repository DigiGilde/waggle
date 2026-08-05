import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

// WCAG 2.4.1: TopNav repeats on every authenticated route, so each of those
// routes has to offer a way past it. PageShell supplies one; Welkom.vue uses
// nldd-page and carries its own nldd-skip-link.
const ROUTES_DIR = join(__dirname);

const routesWithTopNav = readdirSync(ROUTES_DIR)
  .filter((f) => f.endsWith('.vue'))
  .filter((f) => readFileSync(join(ROUTES_DIR, f), 'utf8').includes('topnav/TopNav.vue'));

describe('routes that render TopNav', () => {
  it('finds the routes', () => {
    expect(routesWithTopNav.length).toBeGreaterThan(0);
  });

  it.each(routesWithTopNav)('%s offers a skip link', (file) => {
    const src = readFileSync(join(ROUTES_DIR, file), 'utf8');
    expect(src.includes('PageShell') || src.includes('nldd-skip-link')).toBe(true);
  });
});
