import { defineComponent, h } from 'vue';
import { flushPromises, mount } from '@vue/test-utils';
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { AccountStatusResponse, Target } from '../types/api';
import { api, ApiError } from './client';
import {
  fetchChannelCandidates,
  fetchChannelMentionCandidates,
  mmComposeQk,
  useAllTargets,
  useTargets,
} from './mmCompose';

vi.mock('./client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./client')>()),
  api: { get: vi.fn(), post: vi.fn() },
}));

const post = vi.mocked(api.post);
const get = vi.mocked(api.get);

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

describe('useAllTargets', () => {
  let qc: QueryClient;

  function run<T>(setupFn: () => T): T {
    let result!: T;
    const Harness = defineComponent({
      setup() {
        result = setupFn();
        return () => h('div');
      },
    });
    mount(Harness, { global: { plugins: [[VueQueryPlugin, { queryClient: qc }]] } });
    return result;
  }

  function account(id: string, overrides: Partial<AccountStatusResponse> = {}): AccountStatusResponse {
    return {
      id,
      provider: 'mattermost',
      connected: true,
      label: `Server ${id}`,
      base_url: 'https://mm.example',
      username: 'sam',
      status: 'ok',
      status_detail: null,
      last_verified_at: null,
      ...overrides,
    };
  }

  function target(channelId: string | null, overrides: Partial<Target> = {}): Target {
    return {
      kind: 'channel',
      channel_id: channelId,
      channel_type: 'O',
      display_name: channelId ?? 'iemand',
      avatar_version: 0,
      last_post_at: 0,
      last_viewed_at: 0,
      muted: false,
      ...overrides,
    };
  }

  /** Answers `/api/accounts` plus one targets response (or error) per account. */
  function serve(accounts: AccountStatusResponse[], targets: Record<string, Target[] | Error>) {
    get.mockImplementation((url: string) => {
      if (url.startsWith('/api/accounts')) return Promise.resolve({ accounts });
      const answer = targets[new URL(url, 'http://x').searchParams.get('account_id') ?? ''];
      return answer instanceof Error ? Promise.reject(answer) : Promise.resolve({ items: answer });
    });
  }

  function targetCalls() {
    return get.mock.calls.filter(([url]) => url.startsWith('/api/mm/targets'));
  }

  beforeEach(() => {
    qc = new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } });
    get.mockReset();
  });

  it('merges every connected account, most recently viewed first', async () => {
    serve([account('a1'), account('a2'), account('a3', { connected: false })], {
      a1: [
        target('zeta'),
        target('alfa'),
        target('gepost', { last_post_at: 5 }),
        target('gedeeld', { last_viewed_at: 10 }),
      ],
      a2: [target('gedeeld', { last_viewed_at: 20 })],
    });
    const state = run(() => useAllTargets());
    expect(state.value.isLoading).toBe(true);
    await flushPromises();

    expect(state.value.items.map((t) => [t.accountId, t.channel_id])).toEqual([
      ['a2', 'gedeeld'],
      ['a1', 'gedeeld'],
      ['a1', 'gepost'],
      ['a1', 'alfa'],
      ['a1', 'zeta'],
    ]);
    expect(state.value.items[0].accountLabel).toBe('Server a2');
    expect(state.value.accounts.map((a) => a.id)).toEqual(['a1', 'a2']);
    expect(state.value.isLoading).toBe(false);
  });

  it('leaves out a target without a channel', async () => {
    serve([account('a1')], { a1: [target(null, { kind: 'person' }), target('c1')] });
    const state = run(() => useAllTargets());
    await flushPromises();
    expect(state.value.items.map((t) => t.channel_id)).toEqual(['c1']);
  });

  it('shares its cache entry with useTargets', async () => {
    serve([account('a1')], { a1: [target('c1')] });
    run(() => {
      useTargets('a1');
      return useAllTargets();
    });
    await flushPromises();
    expect(targetCalls()).toHaveLength(1);
  });

  it('keeps the list for as long as the app is open', async () => {
    serve([account('a1')], { a1: [target('c1')] });
    run(() => useAllTargets());
    await flushPromises();
    expect(qc.getQueryCache().find({ queryKey: mmComposeQk.targets('a1') })?.gcTime).toBe(Infinity);
  });

  // A 401 here is a dead Mattermost token, not an ended Waggle session.
  it('keeps a refusal from Mattermost away from the login redirect', async () => {
    serve([account('a1')], { a1: [target('c1')] });
    run(() => useAllTargets());
    await flushPromises();
    expect(targetCalls()).toEqual([
      ['/api/mm/targets?account_id=a1', { skipAuthRedirect: true }],
    ]);
  });

  it('keeps the working account when the other one fails', async () => {
    serve([account('a1'), account('a2')], { a1: [target('c1')], a2: new ApiError(502, null, 'nope') });
    const state = run(() => useAllTargets());
    await vi.waitFor(() => expect(state.value.accountErrors).toHaveLength(1));
    expect(state.value.items).toHaveLength(1);
    expect(state.value.isAllFailed).toBe(false);
    expect(state.value.accountErrors.map((e) => e.label)).toEqual(['Server a2']);
    expect(state.value.pendingAccountIds).toEqual([]);
  });

  it('says it is partial until the last account has answered', async () => {
    let answerA2!: (list: { items: Target[] }) => void;
    get.mockImplementation((url: string) => {
      if (url.startsWith('/api/accounts')) {
        return Promise.resolve({ accounts: [account('a1'), account('a2')] });
      }
      return url.endsWith('account_id=a1')
        ? Promise.resolve({ items: [target('c1')] })
        : new Promise((resolve) => { answerA2 = resolve; });
    });
    const state = run(() => useAllTargets());
    expect(state.value.isPartial).toBe(false);
    await flushPromises();
    expect(state.value.items.map((t) => t.channel_id)).toEqual(['c1']);
    expect(state.value.isLoading).toBe(false);
    expect(state.value.isPartial).toBe(true);
    expect(state.value.pendingAccountIds).toEqual(['a2']);

    answerA2({ items: [target('c2')] });
    await flushPromises();
    expect(state.value.items).toHaveLength(2);
    expect(state.value.isPartial).toBe(false);
    expect(state.value.pendingAccountIds).toEqual([]);
  });

  it('records an error while the earlier items are still there', async () => {
    serve([account('a1')], { a1: [target('c1')] });
    const state = run(() => useAllTargets());
    await flushPromises();

    serve([account('a1')], { a1: new ApiError(502, null, 'nope') });
    state.value.refetch();
    await vi.waitFor(() => expect(state.value.accountErrors).toHaveLength(1));
    expect(state.value.items).toHaveLength(1);
    expect(state.value.isAllFailed).toBe(true);
  });

  it('asks a refusing server once and a failing one three times', async () => {
    serve([account('a1'), account('a2')], {
      a1: new ApiError(401, null, 'verlopen'),
      a2: new ApiError(502, null, 'nope'),
    });
    const state = run(() => useAllTargets());
    await vi.waitFor(() => expect(state.value.accountErrors).toHaveLength(2));

    const asked = (id: string) => targetCalls().filter(([url]) => url.endsWith(`account_id=${id}`));
    expect(asked('a1')).toHaveLength(1);
    expect(asked('a2')).toHaveLength(3);
    expect(state.value.isAllFailed).toBe(true);
  });

  it('tells no account apart from a failure', async () => {
    serve([], {});
    const none = run(() => useAllTargets());
    await flushPromises();
    expect(none.value.hasNoAccount).toBe(true);
    expect(none.value.isAllFailed).toBe(false);
  });
});
