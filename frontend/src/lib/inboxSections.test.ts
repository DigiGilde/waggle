import { describe, expect, it } from 'vitest';

import { partitionInboxSections } from './inboxSections';
import type { Card } from '../types/api';

// Minimal stub - we only care about the fields the partition reads.
function makeCard(overrides: Partial<Card> & { id: string }): Card {
  return {
    source: 'mattermost',
    source_id: 'src-' + overrides.id,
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
      post_id: 'p1',
      channel_id: 'c1',
      channel_name: 'general',
      team_name: 't1',
      permalink: 'https://example/pl/p1',
      author_username: 'user',
      author_display_name: 'User',
      message: 'hi',
      posted_at: '2026-04-20T00:00:00Z',
      thread_root_id: null,
    },
    notes: '',
    created_at: '2026-04-20T00:00:00Z',
    updated_at: '2026-04-20T00:00:00Z',
    ...overrides,
  };
}

const NOW_MS = Date.parse('2026-04-26T12:00:00Z');
const PAST = '2026-04-25T00:00:00Z';
const FUTURE = '2026-05-01T00:00:00Z';

describe('partitionInboxSections', () => {
  it('regel 1: completed_at overschrijft alles (zelfs bubble-future + viewed_at=null)', () => {
    const card = makeCard({
      id: 'a',
      completed_at: PAST,
      bubble_up_at: FUTURE,
      viewed_at: null,
    });
    const out = partitionInboxSections([card], NOW_MS);
    expect(out.voltooid).toEqual([card]);
    expect(out.bubbleUp).toEqual([]);
    expect(out.nieuw).toEqual([]);
  });

  it('regel 2: bubble-future wint over started_at en backlog', () => {
    const card = makeCard({ id: 'b', started_at: PAST, bubble_up_at: FUTURE });
    const out = partitionInboxSections([card], NOW_MS);
    expect(out.bubbleUp).toEqual([card]);
    expect(out.doeNu).toEqual([]);
  });

  it('regel 3: bubble_up_at <= now valt in Doe nu', () => {
    const card = makeCard({
      id: 'c',
      bubble_up_at: PAST,
      viewed_at: '2026-04-25T00:00:00Z',
    });
    const out = partitionInboxSections([card], NOW_MS);
    expect(out.doeNu).toEqual([card]);
    expect(out.backlog).toEqual([]);
    expect(out.bubbleUp).toEqual([]);
  });

  it('regel 4: started_at != null zonder bubble valt in Doe nu', () => {
    const card = makeCard({ id: 'd', started_at: PAST });
    const out = partitionInboxSections([card], NOW_MS);
    expect(out.doeNu).toEqual([card]);
    expect(out.nieuw).toEqual([]);
    expect(out.backlog).toEqual([]);
  });

  it('bubble_up_at <= now AND started_at != null valt in Doe nu', () => {
    const card = makeCard({ id: 'd2', started_at: PAST, bubble_up_at: PAST });
    const out = partitionInboxSections([card], NOW_MS);
    expect(out.doeNu).toEqual([card]);
  });

  it('regel 5: started_at == null + viewed_at == null valt in Nieuw', () => {
    const card = makeCard({ id: 'e', viewed_at: null });
    const out = partitionInboxSections([card], NOW_MS);
    expect(out.nieuw).toEqual([card]);
    expect(out.backlog).toEqual([]);
  });

  it('regel 6: started_at == null + viewed_at != null valt in Backlog', () => {
    const card = makeCard({ id: 'f', viewed_at: PAST });
    const out = partitionInboxSections([card], NOW_MS);
    expect(out.backlog).toEqual([card]);
    expect(out.nieuw).toEqual([]);
  });

  it('lege input geeft 5 lege arrays', () => {
    const out = partitionInboxSections([], NOW_MS);
    expect(out).toEqual({
      doeNu: [],
      nieuw: [],
      backlog: [],
      bubbleUp: [],
      voltooid: [],
    });
  });

  it('elke kaart valt in exact een sectie', () => {
    const cards = [
      makeCard({ id: '1', completed_at: PAST }),
      makeCard({ id: '2', viewed_at: null }),
      makeCard({ id: '3', viewed_at: PAST }),
      makeCard({ id: '4', started_at: PAST }),
      makeCard({ id: '5', bubble_up_at: FUTURE }),
      makeCard({ id: '6', bubble_up_at: PAST }),
    ];
    const out = partitionInboxSections(cards, NOW_MS);
    const total =
      out.doeNu.length
      + out.nieuw.length
      + out.backlog.length
      + out.bubbleUp.length
      + out.voltooid.length;
    expect(total).toBe(cards.length);
  });

  it('sorteert Doe nu en Backlog op position desc', () => {
    const cards = [
      makeCard({ id: 'low', started_at: PAST, position: 100 }),
      makeCard({ id: 'high', started_at: PAST, position: 300 }),
    ];
    const out = partitionInboxSections(cards, NOW_MS);
    expect(out.doeNu.map((c) => c.id)).toEqual(['high', 'low']);
  });

  it('sorteert Bubble-up-toekomst op bubble_up_at asc (eerst-bubblende-bovenaan)', () => {
    const cards = [
      makeCard({ id: 'later', bubble_up_at: '2026-05-10T00:00:00Z' }),
      makeCard({ id: 'sooner', bubble_up_at: '2026-05-01T00:00:00Z' }),
    ];
    const out = partitionInboxSections(cards, NOW_MS);
    expect(out.bubbleUp.map((c) => c.id)).toEqual(['sooner', 'later']);
  });

  it('sorteert Voltooid op updated_at desc (recent-bovenaan)', () => {
    const cards = [
      makeCard({ id: 'old', completed_at: PAST, updated_at: '2026-04-20T00:00:00Z' }),
      makeCard({ id: 'recent', completed_at: PAST, updated_at: '2026-04-25T00:00:00Z' }),
    ];
    const out = partitionInboxSections(cards, NOW_MS);
    expect(out.voltooid.map((c) => c.id)).toEqual(['recent', 'old']);
  });
});
