import { describe, expect, it } from 'vitest';

import { formatDateLong } from './timeFormat';

describe('formatDateLong', () => {
  it('renders an ISO timestamp as a long Dutch date', () => {
    expect(formatDateLong('2026-06-19T14:23:11+00:00')).toBe('19 juni 2026');
  });

  it('accepts a naive timestamp (SQLite stores no offset)', () => {
    expect(formatDateLong('2026-06-19T14:23:11.123456')).toBe('19 juni 2026');
  });

  it('returns an empty string for null, undefined and empty input', () => {
    expect(formatDateLong(null)).toBe('');
    expect(formatDateLong(undefined)).toBe('');
    expect(formatDateLong('')).toBe('');
  });

  it('returns an empty string for an unparseable date', () => {
    expect(formatDateLong('not-a-date')).toBe('');
  });
});
