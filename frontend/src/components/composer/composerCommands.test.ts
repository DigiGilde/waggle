import { describe, expect, it } from 'vitest';

import {
  FORMAT_ITEMS,
  HEADING_LEVELS,
  OVERFLOW_FORMAT_ITEMS,
  PRIMARY_FORMAT_ITEMS,
  normalizeLinkHref,
} from './composerCommands';

describe('composerCommands - the toolbar button set', () => {
  it('gives every item a stable key, a Dutch label and an icon', () => {
    for (const item of FORMAT_ITEMS) {
      expect(item.key, JSON.stringify(item)).toMatch(/^[a-zA-Z]+$/);
      expect(item.label.length, item.key).toBeGreaterThan(1);
      expect(item.icon.length, item.key).toBeGreaterThan(1);
    }
  });

  it('uses each key once, so the active set cannot be ambiguous', () => {
    const keys = FORMAT_ITEMS.map((i) => i.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('splits into inline and overflow groups that together are the whole set', () => {
    expect([...PRIMARY_FORMAT_ITEMS, ...OVERFLOW_FORMAT_ITEMS]).toHaveLength(FORMAT_ITEMS.length);
    expect(PRIMARY_FORMAT_ITEMS.every((i) => !i.overflow)).toBe(true);
    expect(OVERFLOW_FORMAT_ITEMS.every((i) => i.overflow)).toBe(true);
  });

  it('offers the six heading levels the picker renders', () => {
    expect([...HEADING_LEVELS]).toEqual([1, 2, 3, 4, 5, 6]);
  });
});

describe('composerCommands - normalizeLinkHref', () => {
  it('prepends https:// to a scheme-less host', () => {
    expect(normalizeLinkHref('google.com')).toBe('https://google.com');
    expect(normalizeLinkHref('example.org/pad?a=1')).toBe('https://example.org/pad?a=1');
  });

  it('leaves full URLs and mailto:/tel: untouched', () => {
    expect(normalizeLinkHref('https://example.org')).toBe('https://example.org');
    expect(normalizeLinkHref('http://example.org')).toBe('http://example.org');
    expect(normalizeLinkHref('mailto:a@b.nl')).toBe('mailto:a@b.nl');
    expect(normalizeLinkHref('tel:0612345678')).toBe('tel:0612345678');
  });

  it('turns a bare e-mail address into a mailto: link', () => {
    expect(normalizeLinkHref('robbert@example.org')).toBe('mailto:robbert@example.org');
  });

  it('trims and treats empty input as no href', () => {
    expect(normalizeLinkHref('  https://example.org  ')).toBe('https://example.org');
    expect(normalizeLinkHref('   ')).toBe('');
  });
});
