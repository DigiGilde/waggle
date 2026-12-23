/**
 * One channel's messages for the channel page: the newest page kept fresh by a
 * poll, older pages on request. Reading only - nothing here moves a read
 * cursor, so opening a channel leaves the Postvak exactly as it was.
 *
 * Opened at a message, the page starts as a window around that message: no
 * poll, earlier and later pages on request. It becomes the page above once the
 * window reaches the newest message.
 */
import { computed, ref, shallowRef, watch } from 'vue';

import { useQuery } from '@tanstack/vue-query';

import {
  EMPTY_HISTORY,
  appendPage,
  mergeLatest,
  prependPage,
  type ChannelHistory,
} from '../lib/channelHistory';
import type { ChannelPostsResponse } from '../types/api';
import { ApiError, api, retryUnlessRefused } from './client';
import { unreadQk } from './unread';

/** The endpoint's ceiling: what a refresh asks for when the newest page does
 *  not reach back to what is held. */
const WIDEST_PAGE = 200;

export const channelQk = {
  // Under the Postvak's channel key on purpose: a reply, a reaction and a
  // follow invalidate that prefix, and this page has to follow them too.
  history: (accountId: string, channelId: string) =>
    [...unreadQk.channelPosts(accountId, channelId), 'history'] as const,
  // Outside that key on purpose: a window into history is asked for once
  // per visit.
  window: (accountId: string, channelId: string, postId: string) =>
    ['channel-window', accountId, channelId, postId] as const,
};

/** The message a channel address asks to open at. Only a Mattermost id counts:
 *  the endpoint refuses anything else, and the page would show that as a
 *  channel that is not there. */
export function anchorFromQuery(value: unknown): string | undefined {
  return typeof value === 'string' && /^[a-z0-9]{26}$/.test(value) ? value : undefined;
}

/** One cursor at most: the endpoint refuses two. */
interface PageRequest {
  beforeId?: string;
  afterId?: string;
  aroundId?: string;
  limit?: number;
}

function postsUrl(accountId: string, channelId: string, page: PageRequest = {}): string {
  const params = new URLSearchParams({ account_id: accountId });
  if (page.beforeId) params.set('before_id', page.beforeId);
  if (page.afterId) params.set('after_id', page.afterId);
  if (page.aroundId) params.set('around_id', page.aroundId);
  if (page.limit) params.set('limit', String(page.limit));
  return `/api/mm/channels/${encodeURIComponent(channelId)}/posts?${params.toString()}`;
}

// A dead Mattermost token answers 401 too, and that is not a Waggle session
// that ended: the page says so instead of sending the reader to log in.
function fetchPage(
  accountId: string,
  channelId: string,
  page: PageRequest = {},
): Promise<ChannelPostsResponse> {
  return api.get<ChannelPostsResponse>(postsUrl(accountId, channelId, page), {
    skipAuthRedirect: true,
  });
}

const POLL_MS = 30_000;

/** How long until the next refresh. Never again for a channel that is not
 *  there, which no later look will bring back. */
export function pollAfter(error: unknown): number | false {
  const gone = error instanceof ApiError && (error.status === 404 || error.status === 422);
  return gone ? false : POLL_MS;
}

/** Plain ids, not getters: the pages held belong to one channel, so the caller
 *  mounts one instance per channel, and per message it is opened at. */
export function useChannelHistory(accountId: string, channelId: string, anchorId?: string) {
  /** The page follows the channel. Not yet while it is a window into history. */
  const live = ref(!anchorId);

  const around = anchorId
    ? useQuery({
        queryKey: channelQk.window(accountId, channelId, anchorId),
        queryFn: () => fetchPage(accountId, channelId, { aroundId: anchorId }),
        staleTime: Infinity,
        // Never kept for a next visit: nothing refreshes a window, and one
        // older than the cached newest page misses what that page holds.
        gcTime: 0,
        refetchOnWindowFocus: false,
        refetchOnReconnect: false,
        retry: retryUnlessRefused,
      })
    : null;

  const latest = useQuery({
    queryKey: channelQk.history(accountId, channelId),
    queryFn: () => fetchPage(accountId, channelId),
    enabled: live,
    staleTime: 15_000,
    refetchInterval: (query) => pollAfter(query.state.error),
    refetchOnWindowFocus: true,
    retry: retryUnlessRefused,
  });

  /** The answer the page opens with. */
  const opening = around ?? latest;

  // A query without data goes back to pending on every refetch and drops its
  // error. Held here, so a retry or a poll does not swap the reason shown for
  // a spinner.
  const failure = shallowRef<Error | null>(null);
  watch(
    () => [opening.data.value, opening.error.value] as const,
    ([page, error]) => {
      if (page) failure.value = null;
      else if (error) failure.value = error;
    },
    { immediate: true, flush: 'sync' },
  );

  const history = shallowRef<ChannelHistory>(EMPTY_HISTORY);
  let turn = 0;

  async function absorb(page: ChannelPostsResponse): Promise<void> {
    turn += 1;
    const mine = turn;
    let merged = mergeLatest(history.value, page);
    if (merged === 'gap') {
      // More arrived than one page holds. One wider look to close the gap;
      // failing that, start over at the newest messages instead of drawing a
      // list with a hole in it.
      let wide = page;
      try {
        wide = await fetchPage(accountId, channelId, { limit: WIDEST_PAGE });
      } catch {
        // The page in hand is still the newest.
      }
      if (mine !== turn) return;
      merged = mergeLatest(history.value, wide);
      if (merged === 'gap') merged = { messages: wide.messages, hasEarlier: wide.has_earlier };
    }
    history.value = merged;
  }

  // A refresh whose name lookup failed comes back with a blank header. The
  // last one that had a name stays, or the title and the composer under it
  // would come and go with a hiccup.
  const header = shallowRef<ChannelPostsResponse['channel'] | null>(null);

  function showHeader(page: ChannelPostsResponse): void {
    if (page.channel.display_name || !header.value) header.value = page.channel;
  }

  /** The window as first answered. The pages around it grow from that answer,
   *  so one that is asked for again later is not taken. */
  const opened = shallowRef<ChannelPostsResponse | null>(null);

  if (around) {
    watch(
      () => around.data.value,
      (page) => {
        if (!page || opened.value) return;
        opened.value = page;
        showHeader(page);
        history.value = { messages: page.messages, hasEarlier: page.has_earlier };
        if (!page.has_later) live.value = true;
      },
      { immediate: true, flush: 'sync' },
    );
  }

  // Sync, so the header and the messages of one response land in one render.
  watch(
    () => latest.data.value,
    (page) => {
      if (!page || !live.value) return;
      showHeader(page);
      void absorb(page);
    },
    // A page cached before the window was asked for is older than the window,
    // and laid over it would take its newest messages away: with a window only
    // a page that arrives counts.
    { immediate: !around, flush: 'sync' },
  );

  const isLoadingEarlier = ref(false);
  const earlierFailed = ref(false);

  async function loadEarlier(): Promise<void> {
    const oldest = history.value.messages[0];
    if (!oldest || !history.value.hasEarlier || isLoadingEarlier.value) return;
    isLoadingEarlier.value = true;
    earlierFailed.value = false;
    try {
      const page = await fetchPage(accountId, channelId, { beforeId: oldest.post_id });
      showHeader(page);
      // The page is "before that message": worthless once a refresh has put
      // another message at the start.
      if (history.value.messages[0]?.post_id === oldest.post_id) {
        history.value = prependPage(history.value, page);
      }
    } catch {
      earlierFailed.value = true;
    } finally {
      isLoadingEarlier.value = false;
    }
  }

  const isLoadingLater = ref(false);
  const laterFailed = ref(false);

  async function loadLater(): Promise<void> {
    const newest = history.value.messages.at(-1);
    if (!newest || live.value || isLoadingLater.value) return;
    isLoadingLater.value = true;
    laterFailed.value = false;
    try {
      const page = await fetchPage(accountId, channelId, { afterId: newest.post_id });
      showHeader(page);
      history.value = appendPage(history.value, page);
      if (!page.has_later) live.value = true;
    } catch {
      laterFailed.value = true;
    } finally {
      isLoadingLater.value = false;
    }
  }

  /** What Mattermost last said about the reader: the window's own answer until
   *  the page follows the channel. */
  const answer = computed(() => (live.value ? latest.data.value : undefined) ?? opened.value);

  return {
    channel: computed(() => header.value),
    collapsedThreads: computed(() => answer.value?.collapsed_threads ?? false),
    currentUser: computed(() => answer.value?.current_user ?? null),
    messages: computed(() => history.value.messages),
    hasEarlier: computed(() => history.value.hasEarlier),
    /** The message the window was opened at: the thread's own message when a
     *  reply was asked for under collapsed threads. Null without a window. */
    anchorPostId: computed(() => opened.value?.anchor_post_id ?? null),
    /** A window into history: the channel goes on after the newest message
     *  held, and nothing refreshes until the reader has paged that far. */
    hasLater: computed(() => !live.value && history.value.messages.length > 0),
    /** The first look only: a retry after a failure keeps the failure up. */
    isLoading: computed(() => opening.isPending.value && failure.value === null),
    isFetching: computed(() => opening.isFetching.value),
    /** Why there is nothing to show, null once a page has loaded. */
    error: computed(() => failure.value),
    /** A refresh failed: what is shown is from before it. */
    isStale: computed(() => live.value && !!answer.value && latest.isError.value),
    isLoadingEarlier,
    earlierFailed,
    loadEarlier,
    isLoadingLater,
    laterFailed,
    loadLater,
    refetch: () => opening.refetch(),
  };
}
