import { describe, it, expect } from 'vitest';

import {
  buildOnboardingCard,
  buildOnboardingTimeline,
  isOnboardingCard,
  ONBOARDING_CARD_ID,
} from './onboardingCard';
import { partitionTodoSections } from './nogTeDoenSections';
import { nestThreadInChannel, timelineRows } from './nestedTimeline';

const NOW = new Date('2026-07-11T12:00:00Z');

describe('onboardingCard', () => {
  it('lands in "doe-nu", where the tour explains the sections', () => {
    const card = buildOnboardingCard(NOW);
    const sections = partitionTodoSections([card], NOW.getTime());

    expect(sections.doeNu).toEqual([card]);
    expect(sections.nieuw).toEqual([]);
  });

  it('sorts above the real cards', () => {
    const card = buildOnboardingCard(NOW);
    expect(card.position).toBe(0);
  });

  it('recognises itself, and nothing else', () => {
    expect(isOnboardingCard(buildOnboardingCard(NOW))).toBe(true);
    expect(isOnboardingCard({ id: ONBOARDING_CARD_ID })).toBe(true);
    expect(isOnboardingCard({ id: 'some-real-card' })).toBe(false);
  });

  // What the toggle in the card opens, so the tour shows the real thing: the
  // channel around the saved message, with its replies folded behind one row.
  it('shows a channel window with the saved message, its replies folded', () => {
    const { channel, thread } = buildOnboardingTimeline(NOW);
    const timeline = nestThreadInChannel(channel, thread);
    const rows = timelineRows(timeline);

    expect(rows.map((r) => r.indented)).toEqual([false, false, false]);
    expect(rows.filter((r) => r.msg.is_saved)).toHaveLength(1);
    expect(rows[1].msg.is_saved).toBe(true);
    expect(timeline.find((g) => g.own)?.collapse).toBe('Toon 2 antwoorden');

    const times = channel.map((m) => Date.parse(m.posted_at));
    expect([...times].sort((a, b) => a - b)).toEqual(times);
  });

  it('nests those replies under the saved message once the row is opened', () => {
    const { channel, thread } = buildOnboardingTimeline(NOW);
    const rows = timelineRows(
      nestThreadInChannel(channel, thread, { expanded: new Set([thread.root_post_id]) }),
    );

    expect(rows.map((r) => r.indented)).toEqual([false, false, true, true, false]);
    expect(rows[2].msg.message).toContain('antwoord in de thread');
  });
});
