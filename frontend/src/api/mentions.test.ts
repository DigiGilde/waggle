import type { QueryClient } from '@tanstack/vue-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Card, CardContent } from '../types/api';
import { _resetMentionCache } from '../lib/mentionCache';
import { prefetchMentionsForCards } from './mentions';

function makeCard(id: string, channelId: string): Card {
  return {
    id,
    account_id: 'acc-1',
    source: 'mattermost',
    source_id: `post-${id}`,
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
      post_id: `post-${id}`,
      channel_id: channelId,
      channel_name: 'algemeen',
      permalink: '',
      thread_root_id: null,
    },
    notes: '',
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  };
}

function makeContent(message: string): CardContent {
  return {
    post_id: 'p',
    message,
    author_id: 'u1',
    author_username: 'sam',
    author_display_name: 'Sam',
    author_avatar_version: 0,
    channel_display_name: 'Algemeen',
    channel_type: 'O',
    team_name: 'team',
    posted_at: '2026-01-01T00:00:00Z',
    reply_count: 0,
    attachments: [],
  };
}

describe('prefetchMentionsForCards', () => {
  const prefetchQuery = vi.fn().mockResolvedValue(undefined);
  const qc = { prefetchQuery } as unknown as QueryClient;

  beforeEach(() => {
    _resetMentionCache();
    prefetchQuery.mockClear();
  });

  // The @-tokens sit in the message, which the card no longer carries: until
  // the content query answers there is nothing to resolve.
  it('does nothing while the content has not landed yet', () => {
    prefetchMentionsForCards(qc, [makeCard('c1', 'ch-1')], () => undefined);
    expect(prefetchQuery).not.toHaveBeenCalled();
  });

  it('resolves the names in the fetched message, one request per channel', () => {
    const content: Record<string, CardContent> = {
      c1: makeContent('hoi @alice'),
      c2: makeContent('cc @bob'),
      c3: makeContent('en @carol'),
    };
    prefetchMentionsForCards(
      qc,
      [makeCard('c1', 'ch-1'), makeCard('c2', 'ch-1'), makeCard('c3', 'ch-2')],
      (id) => content[id],
    );

    // ch-1 pools alice + bob into one request; ch-2 asks for carol on its own.
    expect(prefetchQuery).toHaveBeenCalledTimes(2);
    const keys = prefetchQuery.mock.calls.map((c) => (c[0] as { queryKey: unknown[] }).queryKey);
    expect(keys).toContainEqual(['resolve-mentions', 'ch-1', 'alice,bob']);
    expect(keys).toContainEqual(['resolve-mentions', 'ch-2', 'carol']);
  });

  it('skips a message without mentions', () => {
    prefetchMentionsForCards(qc, [makeCard('c1', 'ch-1')], () => makeContent('geen mentions hier'));
    expect(prefetchQuery).not.toHaveBeenCalled();
  });
});
