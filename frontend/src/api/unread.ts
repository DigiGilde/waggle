/**
 * Vue-Query hooks for the Postvak: unread channels/threads, the message window
 * a row shows once expanded, and the read-cursor mutations that move it.
 *
 * `useUnread()` is the transport boundary the page depends on: it hands back
 * one reactive state object (rows + per-account failures), refreshed today by
 * a 30s poll. A later push-based transport replaces the `useQueries` below
 * without the page or its components noticing - they only ever read the
 * returned object.
 */
import { type MaybeRefOrGetter, computed, toValue } from 'vue';

import {
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
  type QueryObserverResult,
} from '@tanstack/vue-query';

import type {
  AccountStatusResponse,
  AutoFollowThreadsResponse,
  ChannelReadAllResponse,
  ChannelReadResponse,
  ThreadFollowResponse,
  ThreadPostsResponse,
  ThreadReadResponse,
  TriageChannelRuleList,
  TriagePriority,
  TriageRuleCleared,
  TriageRuleRead,
  UnreadList,
  UnreadPostsResponse,
  UnreadRow,
} from '../types/api';
import { ApiError, api } from './client';
import { useMattermostAccounts } from './hooks';

export const unreadQk = {
  unread: (accountId: string) => ['unread', accountId] as const,
  channelPosts: (accountId: string, channelId: string) =>
    ['unread', accountId, 'channel', channelId] as const,
  threadPosts: (accountId: string, threadId: string) =>
    ['unread', accountId, 'thread', threadId] as const,
  triageRules: (accountId: string, priority: TriagePriority) =>
    ['unread', accountId, 'triage', priority] as const,
};

function unreadUrl(accountId: string): string {
  return `/api/mm/unread?account_id=${encodeURIComponent(accountId)}`;
}

export interface AccountUnreadError {
  accountId: string;
  label: string;
  error: Error;
}

/** A row plus the account it came from - the merge across accounts loses that
 *  otherwise, and a row's own fetches (posts, read cursor) need it. */
export interface PostvakRowData extends UnreadRow {
  accountId: string;
}

/** A row's identity, unique across accounts. A channel id comes from the
 *  Mattermost server the account points at, so two accounts can hand out the
 *  same one - the id alone then keys two different rows the same. */
export function rowKey(row: PostvakRowData): string {
  return `${row.accountId}-${row.channel_id}`;
}

export interface UnreadState {
  rows: PostvakRowData[];
  /** No connected Mattermost account at all - distinct from a fetch failure. */
  hasNoAccount: boolean;
  /** The connected accounts, in account order - also those with no rows.
   *  `baseUrl` is the Mattermost API root; a permalink is built off it. */
  accounts: { id: string; label: string; baseUrl: string }[];
  /** Nothing has resolved yet for any connected account. */
  isLoading: boolean;
  /** Every connected account's fetch failed - `rows` is stale/empty and must
   *  not be read as "nothing unread". */
  isAllFailed: boolean;
  /** One error per account that failed, whether or not others succeeded. */
  accountErrors: AccountUnreadError[];
  refetch: () => void;
}

/** All connected Mattermost accounts' unread rows, merged into one state. */
export function useUnread() {
  const { mattermostAccounts, isLoading: accountsLoading } = useMattermostAccounts();
  const connected = computed(() =>
    mattermostAccounts.value.filter((a: AccountStatusResponse) => a.connected),
  );

  const combined = useQueries({
    queries: computed(() =>
      connected.value.map((a: AccountStatusResponse) => ({
        queryKey: unreadQk.unread(a.id),
        queryFn: () => api.get<UnreadList>(unreadUrl(a.id)),
        staleTime: 15_000,
        refetchInterval: 30_000,
        refetchOnWindowFocus: true,
      })),
    ),
    combine: (results: QueryObserverResult<UnreadList, Error>[]) => {
      const accounts = connected.value;
      const rows: PostvakRowData[] = [];
      const accountErrors: AccountUnreadError[] = [];
      let anySucceeded = false;
      let anyPending = false;
      results.forEach((r, i) => {
        const account = accounts[i];
        if (!account) return;
        // Independently of `data`: Vue Query keeps the last successful payload
        // across a failing poll, so an account can have both. Rendering those
        // rows without their error would present stale unread state as live.
        if (r.isError) {
          accountErrors.push({ accountId: account.id, label: account.label, error: r.error });
        }
        if (r.data) {
          anySucceeded = true;
          rows.push(
            ...r.data.items.map((item) => ({ ...item, accountId: account.id })),
          );
        } else if (!r.isError) {
          anyPending = true;
        }
      });
      return {
        rows,
        accountErrors,
        anySucceeded,
        anyPending,
        refetch: () => results.forEach((r) => r.refetch()),
      };
    },
  });

  return computed<UnreadState>(() => {
    const c = combined.value;
    const hasConnected = connected.value.length > 0;
    return {
      rows: c.rows,
      hasNoAccount: !accountsLoading.value && !hasConnected,
      accounts: connected.value.map((a) => ({
        id: a.id,
        label: a.label,
        baseUrl: a.base_url,
      })),
      isLoading: accountsLoading.value || (hasConnected && !c.anySucceeded && c.anyPending),
      isAllFailed: hasConnected && c.accountErrors.length === connected.value.length,
      accountErrors: c.accountErrors,
      refetch: c.refetch,
    };
  });
}

export function isRateLimited(error: unknown): boolean {
  return error instanceof ApiError && error.status === 429;
}

export function isTokenExpired(error: unknown): boolean {
  return error instanceof ApiError && error.status === 401;
}

/** How much of the channel the window covers: read context before the cursor,
 *  unread messages after it. Widening either is what the "Toon eerdere/latere
 *  berichten" buttons do - the same cursor pattern as `ChannelContextView`. */
interface UnreadWindow {
  before: number;
  after: number;
}

/** No read context: a row opens at its first unread message, and history is
 *  opt-in through "Toon eerdere berichten". */
export const DEFAULT_UNREAD_WINDOW: UnreadWindow = { before: 0, after: 30 };
/** The endpoint's own ceiling on both limits. */
export const MAX_UNREAD_WINDOW = 200;

/** The unread window of one channel. Only ever mounted by an expanded row -
 *  rendering a row never fetches its messages on its own. */
export function useUnreadChannelPosts(
  accountId: MaybeRefOrGetter<string>,
  channelId: MaybeRefOrGetter<string>,
  window: MaybeRefOrGetter<UnreadWindow> = DEFAULT_UNREAD_WINDOW,
) {
  const accId = computed(() => toValue(accountId));
  const chId = computed(() => toValue(channelId));
  const win = computed(() => toValue(window));
  return useQuery(() => ({
    queryKey: [...unreadQk.channelPosts(accId.value, chId.value), win.value.before, win.value.after],
    queryFn: () =>
      api.get<UnreadPostsResponse>(
        `/api/mm/unread/channels/${encodeURIComponent(chId.value)}/posts?account_id=${encodeURIComponent(accId.value)}` +
          `&limit_before=${win.value.before}&limit_after=${win.value.after}`,
      ),
    enabled: computed(() => !!accId.value && !!chId.value),
    // A wider window is the same conversation: keep the messages on screen
    // while it refetches instead of blanking the list.
    placeholderData: (previous: UnreadPostsResponse | undefined) => previous,
    staleTime: 15_000,
    gcTime: Infinity,
  }));
}

/** The threads of one row, each with its unread replies named.
 *
 *  One query per thread, not one call: Mattermost holds a thread's replies and
 *  its cursor apart from the channel's, and the stream is woven from both in
 *  the browser. */
export function useUnreadThreadPosts(
  accountId: MaybeRefOrGetter<string>,
  channelId: MaybeRefOrGetter<string>,
  threadIds: MaybeRefOrGetter<string[]>,
) {
  const accId = computed(() => toValue(accountId));
  const chId = computed(() => toValue(channelId));
  const ids = computed(() => toValue(threadIds));

  return useQueries({
    queries: computed(() =>
      ids.value.map((threadId) => ({
        queryKey: unreadQk.threadPosts(accId.value, threadId),
        queryFn: () =>
          api.get<ThreadPostsResponse>(
            `/api/mm/unread/threads/${encodeURIComponent(threadId)}/posts?account_id=${encodeURIComponent(accId.value)}&channel_id=${encodeURIComponent(chId.value)}`,
          ),
        staleTime: 15_000,
        gcTime: Infinity,
      })),
    ),
    combine: (results: QueryObserverResult<ThreadPostsResponse, Error>[]) => ({
      threads: results.flatMap((r) => (r.data ? [r.data] : [])),
      // A thread that will not load must not read as a thread with nothing
      // unread: the row says so, and its cursor stays where it is.
      isLoading: results.some((r) => r.isLoading),
      failedCount: results.filter((r) => r.isError).length,
      pendingIds: new Set(ids.value.filter((_, i) => results[i]?.isLoading)),
      failedIds: new Set(ids.value.filter((_, i) => results[i]?.isError)),
      refetch: async () => {
        await Promise.all(results.map((r) => r.refetch()));
      },
    }),
  });
}

interface MarkChannelReadVars {
  accountId: string;
  channelId: string;
  /** The oldest post the user did NOT see: `set_post_unread` makes the post it
   *  names the first unread one, so everything before it becomes read. Never
   *  "the newest we fetched" - this moves a cursor every Mattermost client
   *  shares, and that id would swallow whatever arrived unseen. */
  postId: string;
}

interface MarkThreadReadVars {
  accountId: string;
  threadId: string;
  channelId: string;
  /** ms epoch of a reply the user actually saw. */
  timestamp: number;
}

/** Move a channel's read cursor. Answers with the previous cursor, which is
 *  what undo restores. */
export function useMarkChannelRead() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (v: MarkChannelReadVars) =>
      api.post<ChannelReadResponse>(
        `/api/mm/unread/channels/${encodeURIComponent(v.channelId)}/read`,
        { account_id: v.accountId, post_id: v.postId },
      ),
    // Returned, so mutateAsync resolves once the row shows the new state.
    onSuccess: (_data: ChannelReadResponse, v: MarkChannelReadVars) =>
      Promise.all([
        client.invalidateQueries({ queryKey: unreadQk.unread(v.accountId) }),
        client.invalidateQueries({ queryKey: unreadQk.channelPosts(v.accountId, v.channelId) }),
      ]),
  });
}

interface MarkChannelReadAllVars {
  accountId: string;
  channelId: string;
}

/** The unbounded write: everything in the channel, up to Mattermost's clock.
 *  Only for the explicit "mark all read" action - never a substitute for
 *  `useMarkChannelRead` when a caller can name the post it actually saw. */
export function useMarkChannelReadAll() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (v: MarkChannelReadAllVars) =>
      api.post<ChannelReadAllResponse>(
        `/api/mm/unread/channels/${encodeURIComponent(v.channelId)}/read-all`,
        { account_id: v.accountId },
      ),
    onSuccess: (_data: ChannelReadAllResponse, v: MarkChannelReadAllVars) =>
      Promise.all([
        client.invalidateQueries({ queryKey: unreadQk.unread(v.accountId) }),
        client.invalidateQueries({ queryKey: unreadQk.channelPosts(v.accountId, v.channelId) }),
      ]),
  });
}

/** Move a thread's read cursor to the timestamp of a reply the user saw. */
export function useMarkThreadRead() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (v: MarkThreadReadVars) =>
      api.post<ThreadReadResponse>(
        `/api/mm/unread/threads/${encodeURIComponent(v.threadId)}/read`,
        { account_id: v.accountId, channel_id: v.channelId, timestamp: v.timestamp },
      ),
    onSuccess: (_data: ThreadReadResponse, v: MarkThreadReadVars) =>
      Promise.all([
        client.invalidateQueries({ queryKey: unreadQk.unread(v.accountId) }),
        client.invalidateQueries({ queryKey: unreadQk.threadPosts(v.accountId, v.threadId) }),
      ]),
  });
}

interface ThreadFollowingVars {
  accountId: string;
  channelId: string;
  threadId: string;
  following: boolean;
}

/** Follow or unfollow a thread, as Mattermost's own Follow button does. A
 *  followed thread gets its own place in the row once a reply arrives. */
export function useSetThreadFollowing() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (v: ThreadFollowingVars) =>
      api.put<ThreadFollowResponse>(
        `/api/mm/unread/threads/${encodeURIComponent(v.threadId)}/following`,
        { account_id: v.accountId, channel_id: v.channelId, following: v.following },
      ),
    onSuccess: (_data: ThreadFollowResponse, v: ThreadFollowingVars) =>
      Promise.all([
        client.invalidateQueries({ queryKey: unreadQk.unread(v.accountId) }),
        client.invalidateQueries({ queryKey: unreadQk.channelPosts(v.accountId, v.channelId) }),
      ]),
  });
}

interface AutoFollowVars {
  accountId: string;
  channelId: string;
  enabled: boolean;
}

/** Mattermost's per-channel "follow every new thread" setting. The row shows
 *  the new setting at once, goes back to the old one if the write fails, and
 *  is refetched either way so it ends on what Mattermost holds. */
export function useSetAutoFollowThreads() {
  const client = useQueryClient();
  return useMutation<AutoFollowThreadsResponse, Error, AutoFollowVars, { previous?: UnreadList }>({
    mutationFn: (v) =>
      api.put<AutoFollowThreadsResponse>(
        `/api/mm/unread/channels/${encodeURIComponent(v.channelId)}/auto-follow-threads`,
        { account_id: v.accountId, enabled: v.enabled },
      ),
    onMutate: (v) => {
      const key = unreadQk.unread(v.accountId);
      const previous = client.getQueryData<UnreadList>(key);
      client.setQueryData<UnreadList>(key, (list) =>
        list && {
          ...list,
          items: list.items.map((row) =>
            row.channel_id === v.channelId ? { ...row, auto_follow_threads: v.enabled } : row,
          ),
        },
      );
      // Exact: the same prefix also keys this account's message windows.
      void client.cancelQueries({ queryKey: key, exact: true });
      return { previous };
    },
    onError: (_error, v, context) => {
      if (context?.previous) client.setQueryData(unreadQk.unread(v.accountId), context.previous);
    },
    onSettled: (_data, _error, v) =>
      client.invalidateQueries({ queryKey: unreadQk.unread(v.accountId) }),
  });
}

interface PostvakReactionVars {
  accountId: string;
  channelId: string;
  postId: string;
  /** A Mattermost emoji name (`+1`), not the character. */
  emoji: string;
}

/** Both message queries of one account. The bar reacts from a row without
 *  knowing whether it is a channel or a thread, and thread posts are keyed by
 *  thread id, so that side goes by prefix. */
function invalidatePostvakPosts(client: ReturnType<typeof useQueryClient>, v: PostvakReactionVars) {
  client.invalidateQueries({ queryKey: unreadQk.channelPosts(v.accountId, v.channelId) });
  client.invalidateQueries({ queryKey: ['unread', v.accountId, 'thread'] });
}

/** React to a message that has no card, and gets none: this writes to
 *  Mattermost and to nothing of ours. */
export function useAddPostvakReaction() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (v: PostvakReactionVars) =>
      api.post<{ emoji: string }>('/api/mm/reactions', {
        account_id: v.accountId,
        channel_id: v.channelId,
        post_id: v.postId,
        emoji: v.emoji,
      }),
    onSettled: (_data: unknown, _error: unknown, v: PostvakReactionVars) =>
      invalidatePostvakPosts(client, v),
  });
}

/** Take back your own reaction on a message without a card. */
export function useRemovePostvakReaction() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (v: PostvakReactionVars) =>
      api.delete<void>(
        `/api/mm/reactions/${encodeURIComponent(v.postId)}/${encodeURIComponent(v.emoji)}` +
          `?account_id=${encodeURIComponent(v.accountId)}&channel_id=${encodeURIComponent(v.channelId)}`,
      ),
    onSettled: (_data: unknown, _error: unknown, v: PostvakReactionVars) =>
      invalidatePostvakPosts(client, v),
  });
}

interface TriageVars {
  accountId: string;
  channelId: string;
  priority: TriagePriority;
}

interface ClearTriageVars {
  accountId: string;
  channelId: string;
}

/** Your channel overrides of one priority on one server, named. A hidden
 *  channel has no row anywhere, so this list is the only way back to it. */
function triageRulesQuery(accountId: string, priority: TriagePriority) {
  return {
    queryKey: unreadQk.triageRules(accountId, priority),
    queryFn: () =>
      api.get<TriageChannelRuleList>(
        `/api/mm/unread/triage?account_id=${encodeURIComponent(accountId)}&priority=${priority}`,
      ),
  };
}

export function useTriageRules(accountId: MaybeRefOrGetter<string>, priority: TriagePriority) {
  return useQuery(computed(() => triageRulesQuery(toValue(accountId), priority)));
}

/** The same lists for several servers at once, sharing their cache: one per
 *  account id, in order. */
export function useTriageRulesPerAccount(
  accountIds: MaybeRefOrGetter<string[]>,
  priority: TriagePriority,
) {
  return useQueries({
    queries: computed(() => toValue(accountIds).map((id) => triageRulesQuery(id, priority))),
  });
}

/** Put a channel on the Postvak (`top`), in Meelezen (`feed`) or nowhere
 *  (`hidden`) by hand. The rule outranks the seed from here on. */
export function useSetTriage() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (v: TriageVars) =>
      api.put<TriageRuleRead>('/api/mm/unread/triage', {
        account_id: v.accountId,
        scope: 'channel',
        scope_id: v.channelId,
        priority: v.priority,
      }),
    onSuccess: (_data: TriageRuleRead, v: TriageVars) =>
      client.invalidateQueries({ queryKey: unreadQk.unread(v.accountId) }),
  });
}

/** Drop that override and hand the channel back to the Mattermost sidebar.
 *  Asks Mattermost nothing, so it works while the token is broken too. */
export function useClearTriage() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (v: ClearTriageVars) =>
      api.delete<TriageRuleCleared>(
        `/api/mm/unread/triage?account_id=${encodeURIComponent(v.accountId)}` +
          `&scope=channel&scope_id=${encodeURIComponent(v.channelId)}`,
      ),
    onSuccess: (_data: TriageRuleCleared, v: ClearTriageVars) =>
      client.invalidateQueries({ queryKey: unreadQk.unread(v.accountId) }),
  });
}
