import { describe, expect, it } from 'vitest';

import { calverToDate, compareCalver } from './calver';

describe('compareCalver', () => {
  it('orders by year, then month, then day', () => {
    expect(compareCalver('2026.8.7', '2026.8.11')).toBeLessThan(0);
    expect(compareCalver('2026.8.11', '2026.8.7')).toBeGreaterThan(0);
    expect(compareCalver('2025.12.1', '2026.1.1')).toBeLessThan(0);
  });

  it('compares numerically, not lexically', () => {
    // "2026.10.1" < "2026.8.15" as strings; October is later than August.
    expect(compareCalver('2026.8.15', '2026.10.1')).toBeLessThan(0);
  });

  it('is zero for the same version', () => {
    expect(compareCalver('2026.8.11', '2026.8.11')).toBe(0);
  });
});

describe('calverToDate', () => {
  it('reads the version as a date', () => {
    const d = calverToDate('2026.8.11');
    expect(d.getFullYear()).toBe(2026);
    expect(d.getMonth()).toBe(7);
    expect(d.getDate()).toBe(11);
  });
});
