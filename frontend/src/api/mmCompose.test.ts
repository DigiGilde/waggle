import { beforeEach, describe, expect, it, vi } from 'vitest';

import { api } from './client';
import { fetchChannelCandidates, fetchChannelMentionCandidates } from './mmCompose';

vi.mock('./client', () => ({ api: { post: vi.fn() } }));

const post = vi.mocked(api.post);

function body(): Record<string, unknown> {
  return post.mock.calls[0][1] as Record<string, unknown>;
}

describe('fetchChannelCandidates', () => {
  beforeEach(() => {
    post.mockReset();
    post.mockResolvedValue({ users: [], channels: [] });
  });

  it('posts the channel when there is one, so the backend can mark same-team rows', async () => {
    await fetchChannelCandidates('acc-1', 'c-1', 'alg');

    expect(post).toHaveBeenCalledWith(
      '/api/mm/mention-candidates',
      { account_id: 'acc-1', channel_id: 'c-1', q: 'alg', kind: 'channel' },
      { skipAuthRedirect: true },
    );
  });

  it('omits channel_id when no recipient is chosen yet', async () => {
    await fetchChannelCandidates('acc-1', null, 'alg');

    expect(body().channel_id).toBeUndefined();
    expect(body().kind).toBe('channel');
  });

  it('still scopes @-mentions on the channel', async () => {
    await fetchChannelMentionCandidates('acc-1', 'c-1', 'no');

    expect(body().channel_id).toBe('c-1');
    expect(body().kind).toBe('user');
  });
});
