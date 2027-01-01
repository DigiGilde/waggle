import { describe, expect, it } from 'vitest';

import type { ScheduledPost } from '../types/api';
import { formatScheduleLabel } from './scheduledTime';
import { sendProgressNote } from './sendProgress';

const NOW = Date.parse('2027-01-01T12:00:00Z');
const at = (offsetMs: number) => new Date(NOW + offsetMs).toISOString();
const note = (post: Partial<ScheduledPost>) =>
  sendProgressNote(
    { sending_attempts: 0, last_attempt_at: null, scheduled_at: at(0), ...post } as ScheduledPost,
    NOW,
  );

describe('sendProgressNote', () => {
  it('names the next attempt once one has failed', () => {
    const next = at(15 * 60_000);
    expect(note({ state: 'scheduled', sending_attempts: 4, scheduled_at: next })).toBe(
      `Het verzenden is nog niet gelukt. Volgende poging: ${formatScheduleLabel(next)}.`,
    );
  });

  it('says Waggle is checking once the answer stays away', () => {
    expect(note({ state: 'sending', last_attempt_at: at(-60_000) })).toContain(
      'Waggle controleert of het bericht is aangekomen.',
    );
  });

  it.each([
    ['a first attempt still to come', { state: 'scheduled' }],
    ['a send that just started', { state: 'sending', last_attempt_at: at(-59_000) }],
    ['a send not handed over yet', { state: 'sending', sending_attempts: 2 }],
    ['a failed post', { state: 'failed', sending_attempts: 6, last_attempt_at: at(-90_000) }],
  ] as const)('is quiet for %s', (_name, post) => {
    expect(note(post)).toBeNull();
  });
});
