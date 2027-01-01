import { defineComponent, h, ref } from 'vue';
import { flushPromises, mount } from '@vue/test-utils';
import { onlineManager, QueryClient, VueQueryPlugin } from '@tanstack/vue-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { AccountStatusResponse, Sidebar, Target } from '../types/api';
import { api, ApiError } from './client';
import { useUpdateAccount } from './hooks';
import {
  fetchChannelCandidates,
  fetchChannelMentionCandidates,
  mmComposeQk,
  useAllTargets,
  useSidebars,
  useTargets,
} from './mmCompose';

vi.mock('./client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./client')>()),
  api: { get: vi.fn(), post: vi.fn(), put: vi.fn() },
}));

const post = vi.mocked(api.post);
const get = vi.mocked(api.get);
const put = vi.mocked(api.put);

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

describe('useSidebars', () => {
  const empty: Sidebar = { team_order: [], teams: [] };
  let qc: QueryClient;

  function run(ids: () => string[]) {
    let result!: ReturnType<typeof useSidebars>;
    const Harness = defineComponent({
      setup() {
        result = useSidebars(ids);
        return () => h('div');
      },
    });
    const wrapper = mount(Harness, { global: { plugins: [[VueQueryPlugin, { queryClient: qc }]] } });
    return { sidebars: result, wrapper };
  }

  function serve(answers: Record<string, Sidebar | Error | Promise<Sidebar>>) {
    get.mockImplementation(async (url: string) => {
      const answer = await answers[new URL(url, 'http://x').searchParams.get('account_id') ?? ''];
      if (answer instanceof Error) throw answer;
      return answer;
    });
  }

  const asked = (id: string) => get.mock.calls.filter(([url]) => url === `/api/mm/sidebar?account_id=${id}`).length;

  beforeEach(() => {
    qc = new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } });
    get.mockReset();
  });

  it('says per account whether the arrangement is there, failed or still coming', async () => {
    let answerA3!: (s: Sidebar) => void;
    const arranged = { ...empty, team_order: ['t1'] };
    serve({
      a1: arranged,
      a2: new ApiError(502, null, 'nope'),
      a3: new Promise((resolve) => { answerA3 = resolve; }),
    });
    const { sidebars } = run(() => ['a1', 'a2', 'a3']);
    expect(sidebars.value.byAccount).toEqual({ a1: 'loading', a2: 'loading', a3: 'loading' });

    await vi.waitFor(() => expect(sidebars.value.byAccount.a2).toBe('failed'));
    expect(sidebars.value.byAccount).toEqual({ a1: arranged, a2: 'failed', a3: 'loading' });
    answerA3(empty);
    await vi.waitFor(() => expect(sidebars.value.byAccount.a3).toEqual(empty));
  });

  it('asks a refusing server once, a failing one three times, and never sends the reader to the login', async () => {
    serve({ 'a&1': new ApiError(401, null, 'verlopen'), a2: new ApiError(502, null, 'nope') });
    const { sidebars } = run(() => ['a&1', 'a2']);
    await vi.waitFor(() => expect(sidebars.value.byAccount).toEqual({ 'a&1': 'failed', a2: 'failed' }));

    expect(get.mock.calls.filter(([url]) => url.includes('a%261'))).toEqual([
      ['/api/mm/sidebar?account_id=a%261', { skipAuthRedirect: true }],
    ]);
    expect(asked('a2')).toBe(3);
  });

  it('follows the accounts as they come in', async () => {
    serve({ a1: empty, a2: empty });
    const ids = ref<string[]>([]);
    const { sidebars } = run(() => ids.value);
    expect(sidebars.value.byAccount).toEqual({});
    ids.value = ['a2', 'a1'];
    await vi.waitFor(() => expect(sidebars.value.byAccount).toEqual({ a1: empty, a2: empty }));
  });

  it('does not ask again when the reader returns to the window', async () => {
    serve({ a1: new ApiError(404, null, 'nope') });
    const { sidebars } = run(() => ['a1']);
    await vi.waitFor(() => expect(sidebars.value.byAccount.a1).toBe('failed'));
    window.dispatchEvent(new Event('visibilitychange'));
    await flushPromises();
    expect(asked('a1')).toBe(1);
  });

  it('does not ask again when the connection comes back', async () => {
    serve({ a1: new ApiError(404, null, 'nope') });
    const { sidebars } = run(() => ['a1']);
    await vi.waitFor(() => expect(sidebars.value.byAccount.a1).toBe('failed'));
    onlineManager.setOnline(false);
    onlineManager.setOnline(true);
    await flushPromises();
    expect(asked('a1')).toBe(1);
  });

  it('stays failed when the reader comes back to the page, and asks again behind it', async () => {
    serve({ a1: new ApiError(404, null, 'nope') });
    const first = run(() => ['a1']);
    await vi.waitFor(() => expect(first.sidebars.value.byAccount.a1).toBe('failed'));
    first.wrapper.unmount();

    let answer!: (s: Sidebar) => void;
    serve({ a1: new Promise((resolve) => { answer = resolve; }) });
    const { sidebars } = run(() => ['a1']);
    expect(sidebars.value.byAccount.a1).toBe('failed');
    await flushPromises();
    expect(asked('a1')).toBe(2);
    expect(sidebars.value.byAccount.a1).toBe('failed');
    answer(empty);
    await vi.waitFor(() => expect(sidebars.value.byAccount.a1).toEqual(empty));
  });

  it('keeps a failed one failed while it is asked again, until the answer is there', async () => {
    serve({ a1: new ApiError(404, null, 'nope') });
    const { sidebars } = run(() => ['a1']);
    await vi.waitFor(() => expect(sidebars.value.byAccount.a1).toBe('failed'));

    let answer!: (s: Sidebar) => void;
    serve({ a1: new Promise((resolve) => { answer = resolve; }) });
    sidebars.value.retryFailed();
    await flushPromises();
    expect(asked('a1')).toBe(2);
    expect(sidebars.value.byAccount.a1).toBe('failed');
    answer(empty);
    await vi.waitFor(() => expect(sidebars.value.byAccount.a1).toEqual(empty));
  });

  it('keeps the arrangement it has when asking again fails', async () => {
    const arranged = { ...empty, team_order: ['t1'] };
    serve({ a1: arranged });
    const { sidebars } = run(() => ['a1']);
    await vi.waitFor(() => expect(sidebars.value.byAccount.a1).toEqual(arranged));

    serve({ a1: new ApiError(404, null, 'nope') });
    await qc.refetchQueries({ queryKey: ['mm', 'sidebar', 'a1'] });
    expect(asked('a1')).toBe(2);
    expect(sidebars.value.byAccount.a1).toEqual(arranged);
  });

  it('asks the failed ones again on request, and leaves the others alone', async () => {
    serve({ a1: empty, a2: new ApiError(404, null, 'nope') });
    const { sidebars } = run(() => ['a1', 'a2']);
    await vi.waitFor(() => expect(sidebars.value.byAccount.a2).toBe('failed'));

    serve({ a1: empty, a2: empty });
    sidebars.value.retryFailed();
    await vi.waitFor(() => expect(sidebars.value.byAccount.a2).toEqual(empty));
    expect([asked('a1'), asked('a2')]).toEqual([1, 2]);
  });

  it('keeps an answer for five minutes', async () => {
    serve({ a1: empty });
    const first = run(() => ['a1']);
    await flushPromises();
    first.wrapper.unmount();
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 4 * 60_000);
    const { sidebars } = run(() => ['a1']);
    // At once, so going back to the page draws the tree in its first render.
    expect(sidebars.value.byAccount.a1).toEqual(empty);
    await flushPromises();
    expect(asked('a1')).toBe(1);
    vi.restoreAllMocks();
  });

  it('asks again after the token of its server was replaced, and not after a rename', async () => {
    const old = { ...empty, team_order: ['t1'] };
    const fresh = { ...empty, team_order: ['t2'] };
    put.mockResolvedValue({});
    let update!: ReturnType<typeof useUpdateAccount>;
    const Settings = defineComponent({
      setup() {
        update = useUpdateAccount();
        return () => h('div');
      },
    });
    mount(Settings, { global: { plugins: [[VueQueryPlugin, { queryClient: qc }]] } });

    serve({ a1: old });
    const first = run(() => ['a1']);
    await vi.waitFor(() => expect(first.sidebars.value.byAccount.a1).toEqual(old));
    first.wrapper.unmount();

    serve({ a1: fresh });
    await update.mutateAsync({ id: 'a1', label: 'Werk' });
    const renamed = run(() => ['a1']);
    await flushPromises();
    expect(renamed.sidebars.value.byAccount.a1).toEqual(old);
    expect(asked('a1')).toBe(1);
    renamed.wrapper.unmount();

    // The new token may be another Mattermost user's.
    await update.mutateAsync({ id: 'a1', token: 'new-token' });
    const { sidebars } = run(() => ['a1']);
    expect(sidebars.value.byAccount.a1).toBe('loading');
    await vi.waitFor(() => expect(sidebars.value.byAccount.a1).toEqual(fresh));
  });

  it('asks again once the answer is older than that', async () => {
    serve({ a1: empty });
    const first = run(() => ['a1']);
    await flushPromises();
    first.wrapper.unmount();
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 6 * 60_000);
    run(() => ['a1']);
    await flushPromises();
    expect(asked('a1')).toBe(2);
    vi.restoreAllMocks();
  });
});
