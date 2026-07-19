import { describe, it, expect } from 'vitest';

import { buildOnboardingCard, isOnboardingCard, ONBOARDING_CARD_ID } from './onboardingCard';
import { partitionInboxSections } from './inboxSections';

const NOW = new Date('2026-07-11T12:00:00Z');

describe('onboardingCard', () => {
  it('lands in "doe-nu", where the tour explains the sections', () => {
    const card = buildOnboardingCard(NOW);
    const sections = partitionInboxSections([card], NOW.getTime());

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
});
