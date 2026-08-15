import { describe, expect, it } from 'vitest';

import type { Card, CardContent } from '../../types/api';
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
    source_data: {
      post_id: 'post-1',
      channel_id: 'ch-1',
      channel_name: 'algemeen',
      permalink: '',
    },
    notes: '',
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

function makeContent(overrides: Partial<CardContent> = {}): CardContent {
  return {
    post_id: 'post-1',
    message: '',
    author_id: 'u1',
    author_username: '',
    author_display_name: '',
    author_avatar_version: 0,
    channel_display_name: '',
    channel_type: 'O',
    team_name: '',
    posted_at: '2026-01-01T00:00:00Z',
    reply_count: 0,
    attachments: [],
    ...overrides,
  };
}

describe('cardMatchesQuery', () => {
  it('empty query matches everything', () => {
    expect(cardMatchesQuery(makeCard(), '', undefined)).toBe(true);
  });

  it('matches the message text case-insensitively', () => {
    const card = makeCard();
    const content = makeContent({ message: 'Sprint Review morgen' });
    expect(cardMatchesQuery(card, 'sprint', content)).toBe(true);
    expect(cardMatchesQuery(card, 'afwezig', content)).toBe(false);
  });

  it('matches author and channel from the fetched content', () => {
    const content = makeContent({
      author_display_name: 'Noor de Vries',
      author_username: 'noor',
      channel_display_name: 'Team Platform',
    });
    expect(cardMatchesQuery(makeCard(), 'noor de', content)).toBe(true);
    expect(cardMatchesQuery(makeCard(), 'noor', content)).toBe(true);
    expect(cardMatchesQuery(makeCard(), 'platform', content)).toBe(true);
  });

  it('matches the channel name from the card refs, so search works before content lands', () => {
    expect(cardMatchesQuery(makeCard(), 'algemeen', undefined)).toBe(true);
  });

  it('matches the card notes', () => {
    const card = makeCard({ notes: 'Terugkomen op de begroting' });
    expect(cardMatchesQuery(card, 'begroting', undefined)).toBe(true);
    expect(cardMatchesQuery(card, 'BEGROTING', undefined)).toBe(true);
    expect(cardMatchesQuery(card, 'planning', undefined)).toBe(false);
  });
});
