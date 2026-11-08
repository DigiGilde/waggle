import { describe, expect, it } from 'vitest';

import type { ScheduledPost } from '../types/api';
import { EDIT_FORGOTTEN_AFTER_MS, isForgottenEdit, isOverdue } from './editHold';

const NOW = Date.parse('2026-11-08T10:00:00Z');
const iso = (ms: number) => new Date(ms).toISOString();

function post(overrides: Partial<ScheduledPost> = {}): ScheduledPost {
  return {
    state: 'scheduled',
    scheduled_at: iso(NOW - EDIT_FORGOTTEN_AFTER_MS),
    editing_until: iso(NOW + 60_000),
    ...overrides,
  } as ScheduledPost;
}

describe('isOverdue', () => {
  it('is true at and after the scheduled time', () => {
    expect(isOverdue(post({ scheduled_at: iso(NOW) }), NOW)).toBe(true);
    expect(isOverdue(post({ scheduled_at: iso(NOW - 1) }), NOW)).toBe(true);
  });
  it('is false before it', () => {
    expect(isOverdue(post({ scheduled_at: iso(NOW + 1) }), NOW)).toBe(false);
  });
  it('is false for a post that is not scheduled', () => {
    expect(isOverdue(post({ state: 'sent' }), NOW)).toBe(false);
  });
});

describe('isForgottenEdit', () => {
  it('is true at exactly 5 minutes past the send time', () => {
    expect(isForgottenEdit(post(), NOW)).toBe(true);
  });
  it('is false just under 5 minutes', () => {
    expect(isForgottenEdit(post({ scheduled_at: iso(NOW - EDIT_FORGOTTEN_AFTER_MS + 1) }), NOW)).toBe(false);
  });
  it('is false without a hold', () => {
    expect(isForgottenEdit(post({ editing_until: null }), NOW)).toBe(false);
    expect(isForgottenEdit(post({ editing_until: undefined }), NOW)).toBe(false);
  });
  it('is false once the hold expired, also at the boundary', () => {
    expect(isForgottenEdit(post({ editing_until: iso(NOW - 1) }), NOW)).toBe(false);
    expect(isForgottenEdit(post({ editing_until: iso(NOW) }), NOW)).toBe(false);
  });
  it('is false for a post that is not scheduled', () => {
    expect(isForgottenEdit(post({ state: 'sending' }), NOW)).toBe(false);
  });
});
