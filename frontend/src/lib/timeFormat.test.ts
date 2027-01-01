import { describe, expect, it } from 'vitest';

import { formatDateLong, formatDateTime } from './timeFormat';

describe('formatDateLong', () => {
  it('renders an ISO timestamp as a long Dutch date', () => {
    expect(formatDateLong('2026-06-19T14:23:11+00:00')).toBe('19 juni 2026');
  });

  it('accepts a naive timestamp (no offset)', () => {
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

describe('formatDateTime', () => {
  it('renders the date and the time to the minute', () => {
    expect(formatDateTime('2025-02-05T17:48:30')).toMatch(/^5 feb 2025,? 17:48$/);
  });

  it('tells two moments on one day apart', () => {
    expect(formatDateTime('2025-02-05T17:48:00')).not.toBe(formatDateTime('2025-02-05T19:48:00'));
  });
});
