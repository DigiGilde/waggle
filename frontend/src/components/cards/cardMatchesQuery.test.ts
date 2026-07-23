import { describe, expect, it } from 'vitest';

import type { Card } from '../../types/api';
import { cardMatchesQuery } from './cardListConfig';

function makeCard(overrides: Partial<Card> = {}): Card {
  return {
    id: 'c1',
    account_id: null,
    source: 'mattermost',
    source_id: 'post-1',
    track: 'inbox',
    position: 100,
    started_at: null,
    completed_at: null,
    bubble_up_at: null,
    is_bubbled: false,
    viewed_at: null,
    cleanup_status: 'not_applicable',
    cleanup_attempts: 0,
    cleanup_last_error: null,
    cleanup_last_attempt_at: null,
    cleanup_scheduled_at: null,
    source_data: {},
    notes: '',
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

describe('cardMatchesQuery', () => {
  it('empty query matches everything', () => {
    expect(cardMatchesQuery(makeCard(), '')).toBe(true);
  });

  it('matches the message text case-insensitively', () => {
    const card = makeCard({ source_data: { message: 'Sprint Review morgen' } });
    expect(cardMatchesQuery(card, 'sprint')).toBe(true);
    expect(cardMatchesQuery(card, 'afwezig')).toBe(false);
  });

  it('matches the card notes', () => {
    const card = makeCard({ notes: 'Terugkomen op de begroting' });
    expect(cardMatchesQuery(card, 'begroting')).toBe(true);
    expect(cardMatchesQuery(card, 'BEGROTING')).toBe(true);
    expect(cardMatchesQuery(card, 'planning')).toBe(false);
  });
});
