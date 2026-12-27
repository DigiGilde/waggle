import { computed, type Ref } from 'vue';
import {
  useInfiniteQuery,
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
  type QueryObserverResult,
  type UseQueryReturnType,
} from '@tanstack/vue-query';

import {
  type AccountsResponse,
  type AccountStatusResponse,
  type Card,
  type CardList,
  type CardTrack,
  type ChannelContextResponse,
  type MeResponse,
  type OutgoingDestination,
  type Settings,
  type ThreadResponse,
} from '../types/api';
import { clearMentionCache } from '../lib/mentionCache';
import { clearPersonalLocalStorage } from '../lib/localTraces';
import { clearPdfPreviewCache } from '../lib/pdfPreviewCache';
import { documentPreviewAvailable } from '../stores/documentPreview';
import { api } from './client';

export const qk = {
  me: ['auth', 'me'] as const,
  cards: ['cards'] as const,
  readingList: ['reading-list'] as const,
  accounts: ['accounts'] as const,
  settings: ['settings'] as const,
  thread: (cardId: string) => ['thread', cardId] as const,
  context: (cardId: string) => ['mm-context', cardId] as const,
  // Prefix and leaf: a reaction knows the post it hit, not its root, so
  // invalidation goes by prefix.
  postThreads: (cardId: string) => ['post-thread', cardId] as const,
  postThread: (cardId: string, postId: string) =>
    ['post-thread', cardId, postId] as const,
};

export type { MeResponse };

export function useMe(): UseQueryReturnType<MeResponse, Error> {
  return useQuery({
    queryKey: qk.me,
    queryFn: async () => {
      const me = await api.get<MeResponse>('/api/auth/me', { skipAuthRedirect: true });
      documentPreviewAvailable.value = me.document_preview === true;
      return me;
    },
    retry: false,
    staleTime: 60_000,
  });
}

export function useAcceptTerms() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { version: number }) =>
      api.post<MeResponse>('/api/me/accept-terms', body),
    onSuccess: (data) => {
      qc.setQueryData(qk.me, data);
    },
  });
}

export interface DeleteMeResponse {
  account_deleted: boolean;
  logout_url: string | null;
}

export function useDeleteMe() {
  return useMutation({
    mutationFn: (body: { confirmation: string }) =>
      api.delete<DeleteMeResponse>('/api/me', body, { skipAuthRedirect: true }),
  });
}

export interface LogoutResponse {
  logout_url: string | null;
}

export function useLogout() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post<LogoutResponse>('/api/auth/logout'),
    // Navigate from onSettled (not the caller) so navigation waits for the
    // POST response: the Set-Cookie that clears waggle_session must land
    // before we leave the page. Navigate top-level to the Keycloak
    // end-session URL so the SSO session is actually terminated - a fetch
    // that follows the 302 would swallow that cross-origin request.
    onSettled: (data) => {
      qc.clear();
      // wipe persisted personal data too, not just the query cache
      clearMentionCache();
      clearPersonalLocalStorage();
      clearPdfPreviewCache();
      window.location.href = data?.logout_url ?? '/inloggen';
    },
  });
}

export function useCards(): UseQueryReturnType<CardList, Error> {
  return useQuery({
    queryKey: qk.cards,
    queryFn: () => api.get<CardList>('/api/cards'),
    staleTime: 15_000,
    refetchInterval: 30_000,
    refetchOnWindowFocus: true,
  });
}

export interface PatchCardArgs {
  id: string;
  track?: CardTrack;
  position?: number;
  // Tri-state: ISO string = set timestamp, null = clear timestamp, undefined = unchanged.
  started_at?: string | null;
  // Tri-state: ISO string = set timestamp, null = clear timestamp, undefined = unchanged.
  completed_at?: string | null;
  // Set to string -> bubble_up_at is set; explicit null -> clear; undefined -> leave untouched.
  bubble_up_at?: string | null;
  // Set to string -> viewed_at is set; explicit null -> clear (reset to Nieuw); undefined -> leave untouched.
  viewed_at?: string | null;
}

interface PatchCardContext {
  prevCards: CardList | undefined;
  prevReading: CardList | undefined;
}

const PATCH_CARD_KEY = ['patchCard'];

export function usePatchCard() {
  const qc = useQueryClient();
  return useMutation<Card, Error, PatchCardArgs, PatchCardContext>({
    mutationKey: PATCH_CARD_KEY,
    mutationFn: (args) => {
      // Build body; omit undefined fields so the backend leaves them unchanged.
      const body: Record<string, unknown> = {};
      if (args.track !== undefined) body.track = args.track;
      if (args.position !== undefined) body.position = args.position;
      if (args.started_at !== undefined) body.started_at = args.started_at;
      if (args.completed_at !== undefined) body.completed_at = args.completed_at;
      if (args.bubble_up_at !== undefined) body.bubble_up_at = args.bubble_up_at;
      if (args.viewed_at !== undefined) body.viewed_at = args.viewed_at;
      return api.patch<Card>(`/api/cards/${args.id}`, body);
    },
    onMutate: (args) => {
      // Snapshot the current cache so we can roll back on error.
      const prevCards = qc.getQueryData<CardList>(qk.cards);
      const prevReading = qc.getQueryData<CardList>(qk.readingList);

      // Apply the optimistic patch to whichever list contains the card.
      // If the card isn't in a given list (findIndex < 0), the list is
      // returned unchanged - this covers e.g. patching a todo card via
      // reading-list code paths.
      const applyPatch = (list: CardList | undefined): CardList | undefined => {
        if (!list) return list;
        const idx = list.items.findIndex((c) => c.id === args.id);
        if (idx < 0) return list;
        const patched: Card = { ...list.items[idx] };
        if (args.track !== undefined) patched.track = args.track;
        if (args.started_at !== undefined) patched.started_at = args.started_at ?? null;
        if (args.completed_at !== undefined) patched.completed_at = args.completed_at ?? null;
        if (args.bubble_up_at !== undefined) patched.bubble_up_at = args.bubble_up_at ?? null;
        if (args.viewed_at !== undefined) patched.viewed_at = args.viewed_at ?? null;
        // Apply position optimistically too. Without this, drop animations
        // briefly snap cards back to their old position before the server
        // response arrives. The server may renumber when min-gap < 2 or
        // spread > 1M (renumber_column_if_needed); in that case the
        // post-onSettled invalidate reconciles to the truth.
        if (args.position !== undefined) patched.position = args.position;
        return {
          ...list,
          items: [...list.items.slice(0, idx), patched, ...list.items.slice(idx + 1)],
        };
      };

      // setQueryData runs SYNCHRONOUSLY inside onMutate so the optimistic
      // state lands in the same tick as the DnD setActiveId(null) state
      // change. Awaiting cancelQueries before setQueryData would push the
      // cache update into a microtask, causing a one-frame flicker on drop
      // where the dropped card briefly reappears at its pre-drag position
      // before the cache update lands. See #41.
      qc.setQueryData<CardList | undefined>(qk.cards, applyPatch);
      qc.setQueryData<CardList | undefined>(qk.readingList, applyPatch);

      // Cancel in-flight refetches so a stale response cannot overwrite
      // the optimistic patch. Fire-and-forget: the rare race where a
      // response lands between setQueryData and cancellation is reconciled
      // by onSettled invalidate.
      qc.cancelQueries({ queryKey: qk.cards });
      qc.cancelQueries({ queryKey: qk.readingList });

      return { prevCards, prevReading };
    },
    onError: (_err, _args, ctx) => {
      // Restore snapshots on failure. Per-mutation context keeps concurrent
      // patches isolated (TanStack creates a fresh ctx for each mutation).
      if (ctx?.prevCards !== undefined) qc.setQueryData(qk.cards, ctx.prevCards);
      if (ctx?.prevReading !== undefined) qc.setQueryData(qk.readingList, ctx.prevReading);
    },
    onSettled: () => {
      // Reconcile optimistic state with the server truth on both success
      // and error. On success this fills in server-only fields the
      // optimistic patch couldn't compute (e.g. cleanup_status="pending"
      // for MM cards marked done server-side).
      // An earlier patch's refetch would undo the later patches' optimistic state.
      if (qc.isMutating({ mutationKey: PATCH_CARD_KEY }) > 1) return;
      qc.invalidateQueries({ queryKey: qk.cards });
      qc.invalidateQueries({ queryKey: qk.readingList });
    },
  });
}

export function useNotedCards(): UseQueryReturnType<CardList, Error> {
  return useQuery({
    queryKey: [...qk.cards, 'noted'],
    queryFn: () => api.get<CardList>('/api/cards?has_notes=true'),
    staleTime: 10_000,
  });
}

export function useReadingList(): UseQueryReturnType<CardList, Error> {
  return useQuery({
    queryKey: qk.readingList,
    queryFn: () => api.get<CardList>('/api/cards/reading-list'),
    staleTime: 15_000,
    refetchInterval: 30_000,
    refetchOnWindowFocus: true,
  });
}

export function useMarkViewed() {
  const qc = useQueryClient();
  return useMutation<Card, Error, string, { prevCards: CardList | undefined }>({
    mutationFn: (id: string) => api.post<Card>(`/api/cards/${id}/mark-viewed`),
    // Optimistic update: set viewed_at synchronously so the card-detail modal
    // (which renders against the cached card) opens with the post-view state.
    // Otherwise activeStage in CardActions briefly resolves to 'nieuw' before
    // the server response lands, causing a Nieuw->Backlog flicker on open.
    onMutate: (id) => {
      const prevCards = qc.getQueryData<CardList>(qk.cards);
      const nowIso = new Date().toISOString();
      const applyViewed = (list: CardList | undefined): CardList | undefined => {
        if (!list) return list;
        const idx = list.items.findIndex((c) => c.id === id);
        if (idx < 0) return list;
        return {
          ...list,
          items: [
            ...list.items.slice(0, idx),
            { ...list.items[idx], viewed_at: nowIso },
            ...list.items.slice(idx + 1),
          ],
        };
      };
      qc.setQueryData<CardList | undefined>(qk.cards, applyViewed);
      qc.cancelQueries({ queryKey: qk.cards });
      return { prevCards };
    },
    onError: (_err, _id, ctx) => {
      if (ctx?.prevCards !== undefined) qc.setQueryData(qk.cards, ctx.prevCards);
    },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: qk.cards });
    },
  });
}

export function useUpdateNotes() {
  const qc = useQueryClient();
  return useMutation({
    // One at a time: overtaking requests would store the older text last.
    scope: { id: 'card-notes' },
    mutationFn: (args: { id: string; notes: string }) =>
      api.put<Card>(`/api/cards/${args.id}/notes`, { notes: args.notes }),
    // Use setQueryData (not invalidateQueries) so saving notes does not
    // trigger a refetch. A refetch flows the new value through
    // MarkdownEditor's watch -> editor.commands.setContent, which
    // resets the editor selection and makes the cursor jump mid-typing.
    onSuccess: (updated) => {
      const applyNotes = (list: CardList | undefined): CardList | undefined => {
        if (!list) return list;
        const idx = list.items.findIndex((c) => c.id === updated.id);
        if (idx < 0) return list;
        return {
          ...list,
          items: [
            ...list.items.slice(0, idx),
            { ...list.items[idx], notes: updated.notes, updated_at: updated.updated_at },
            ...list.items.slice(idx + 1),
          ],
        };
      };
      for (const queryKey of [qk.cards, qk.readingList]) {
        // A list request already under way may carry the text from before this save.
        const racing = qc.isFetching({ queryKey }) > 0;
        // By prefix, so the list behind /notities is included.
        qc.setQueriesData<CardList | undefined>({ queryKey }, applyNotes);
        if (racing) void qc.invalidateQueries({ queryKey });
      }
    },
  });
}

export function useRetryCleanup() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.post<Card>(`/api/cards/${id}/retry-cleanup`),
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.cards }),
  });
}

// 410 (window expired) bubbles up so callers can show "te laat" messaging;
// onSettled invalidates on both success and failure to converge on server state.
export function useCancelCleanup() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.post<Card>(`/api/cards/${id}/cancel-cleanup`),
    onSettled: () => {
      qc.invalidateQueries({ queryKey: qk.cards });
      qc.invalidateQueries({ queryKey: qk.readingList });
    },
  });
}

export function useAccounts(): UseQueryReturnType<AccountsResponse, Error> {
  return useQuery({
    queryKey: qk.accounts,
    queryFn: () => api.get<AccountsResponse>('/api/accounts'),
    staleTime: 30_000,
  });
}

// Computed list of the connected Mattermost accounts, in API order.
export function useMattermostAccounts() {
  const accounts = useAccounts();
  return {
    ...accounts,
    mattermostAccounts: computed<AccountStatusResponse[]>(() =>
      (accounts.data.value?.accounts ?? []).filter((a) => a.provider === 'mattermost'),
    ),
  };
}

export function useCreateAccount() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (args: { token: string; base_url?: string; label?: string }) =>
      api.post<AccountStatusResponse>('/api/accounts', {
        token: args.token,
        base_url: args.base_url,
        label: args.label,
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.accounts }),
  });
}

export function useUpdateAccount() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (args: { id: string; token?: string; base_url?: string; label?: string }) =>
      api.put<AccountStatusResponse>(`/api/accounts/${args.id}`, {
        token: args.token,
        base_url: args.base_url,
        label: args.label,
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.accounts }),
  });
}

export function useDeleteAccount() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      api.delete<{ deleted: boolean }>(`/api/accounts/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.accounts }),
  });
}

export function useSettings(): UseQueryReturnType<Settings, Error> {
  return useQuery({
    queryKey: qk.settings,
    queryFn: () => api.get<Settings>('/api/settings'),
    staleTime: 60_000,
  });
}

export function usePutSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (patch: Partial<Settings>) => api.put<Settings>('/api/settings', patch),
    onSuccess: (data) => qc.setQueryData(qk.settings, data),
  });
}

export function useMarkHintSeen() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (key: string) => api.post<Settings>('/api/settings/hints-seen', { key }),
    // Optimistic: hide the hint immediately. No rollback on error - the dismissal
    // sticks for this session; a later refetch may resurface it. That is fine.
    onMutate: (key: string) => {
      const prev = qc.getQueryData<Settings>(qk.settings);
      if (prev && !prev.hints_seen.includes(key)) {
        qc.setQueryData<Settings>(qk.settings, { ...prev, hints_seen: [...prev.hints_seen, key] });
      }
    },
    onSuccess: (data) => qc.setQueryData(qk.settings, data),
  });
}

// cardId/enabled are getters, not plain values: the card-details modal keeps
// the same component instance while stepping with j/k, so a captured-once id
// would keep fetching the previous card's thread.
export function useThread(
  cardId: () => string,
  enabled: () => boolean,
): UseQueryReturnType<ThreadResponse, Error> {
  // Thread endpoint is expensive (4 MM API calls). Within 5 min we reuse the
  // cache so reopening the modal is fast; gcTime: Infinity so data does not
  // disappear while the app is open.
  return useQuery(() => ({
    queryKey: qk.thread(cardId()),
    queryFn: () => api.get<ThreadResponse>(`/api/mm/thread/${cardId()}`),
    enabled: enabled(),
    staleTime: 5 * 60_000,
    gcTime: Infinity,
  }));
}

export interface OpenedThreads {
  threads: Map<string, ThreadResponse>;
  pending: Set<string>;
  failed: Set<string>;
  /** In flight, first fetch or retry: a failed query stays isError while it refetches. */
  refetching: Set<string>;
}

/** One thread query per opened root, combined into one lookup for the view. */
export function usePostThreads(
  cardId: () => string,
  postIds: () => string[],
): Ref<OpenedThreads> {
  return useQueries({
    queries: computed(() =>
      postIds().map((postId) => ({
        queryKey: qk.postThread(cardId(), postId),
        queryFn: () =>
          api.get<ThreadResponse>(
            `/api/mm/context/${cardId()}/thread/${encodeURIComponent(postId)}`,
          ),
        staleTime: 5 * 60_000,
        gcTime: Infinity,
      })),
    ),
    combine: (results: QueryObserverResult<ThreadResponse, Error>[]): OpenedThreads => {
      const ids = postIds();
      const out: OpenedThreads = {
        threads: new Map(),
        pending: new Set(),
        failed: new Set(),
        refetching: new Set(),
      };
      results.forEach((r, i) => {
        const id = ids[i];
        if (!id) return;
        if (r.isFetching) out.refetching.add(id);
        if (r.data) out.threads.set(id, r.data);
        else if (r.isError) out.failed.add(id);
        else out.pending.add(id);
      });
      return out;
    },
  });
}

type ContextPageParam = { dir: 'initial' } | { dir: 'before' | 'after'; cursor: string };

function contextUrl(cardId: string, param: ContextPageParam): string {
  if (param.dir === 'initial') return `/api/mm/context/${cardId}`;
  return `/api/mm/context/${cardId}?${param.dir}_id=${encodeURIComponent(param.cursor)}`;
}

export function useChannelContext(cardId: string, enabled: Ref<boolean>) {
  return useInfiniteQuery({
    queryKey: qk.context(cardId),
    initialPageParam: { dir: 'initial' } as ContextPageParam,
    queryFn: ({ pageParam }) =>
      api.get<ChannelContextResponse>(contextUrl(cardId, pageParam)),
    getPreviousPageParam: (first: ChannelContextResponse): ContextPageParam | undefined =>
      first.has_more_before && first.oldest_post_id
        ? { dir: 'before', cursor: first.oldest_post_id }
        : undefined,
    getNextPageParam: (last: ChannelContextResponse): ContextPageParam | undefined =>
      last.has_more_after && last.newest_post_id
        ? { dir: 'after', cursor: last.newest_post_id }
        : undefined,
    enabled,
    // Never refetch on its own: a full refetch replays the chain forward from
    // pages[0], and a before-page cannot name its forward cursor, so every page
    // after it is dropped. See the truncation test in hooks.test.ts.
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    gcTime: Infinity,
  });
}

export function useTriggerSync() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (provider: 'mattermost') =>
      api.post(`/api/sync/${provider}`),
    onSuccess: () => {
      setTimeout(() => {
        qc.invalidateQueries({ queryKey: qk.cards });
      }, 2000);
    },
  });
}

export function useTriggerAccountSync() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (accountId: string) => api.post(`/api/sync/account/${accountId}`),
    onSuccess: () => {
      // Refresh "Laatste sync" / status, and cards once the background
      // sync has had a moment to run.
      qc.invalidateQueries({ queryKey: qk.accounts });
      setTimeout(() => {
        qc.invalidateQueries({ queryKey: qk.accounts });
        qc.invalidateQueries({ queryKey: qk.cards });
      }, 2000);
    },
  });
}

export interface CreateReplyInput {
  cardId: string;
  message: string;
  /** Local parked-file refs; the backend uploads them to MM at send-time. */
  fileRefs: string[];
  /** Stable per-logical-reply key so a retry after a lost response dedupes. */
  idempotencyKey?: string;
  /** 'channel' posts as a new message in the card's channel. */
  destination?: OutgoingDestination;
}

export interface CreateReplyResponse {
  post_id: string;
  created_at: number;
}

export function useCreateReply() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: CreateReplyInput): Promise<CreateReplyResponse> => {
      const r = await fetch(`/api/cards/${input.cardId}/reply`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          message: input.message,
          file_refs: input.fileRefs,
          idempotency_key: input.idempotencyKey,
          destination: input.destination,
        }),
      });
      if (!r.ok) {
        const body = await r.json().catch(() => ({}));
        const detail = body?.detail ?? `HTTP ${r.status}`;
        const err = new Error(detail) as Error & { status?: number };
        err.status = r.status;
        throw err;
      }
      return r.json();
    },
    onSuccess: (_data, input) => {
      queryClient.invalidateQueries({ queryKey: qk.thread(input.cardId) });
    },
  });
}

export interface ReactionMutationInput {
  cardId: string;
  postId: string;
  emoji: string;
}

export function useAddReaction() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: ReactionMutationInput) => {
      const r = await fetch(
        `/api/cards/${input.cardId}/reactions/${input.postId}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({ emoji: input.emoji }),
        },
      );
      if (!r.ok) {
        const body = await r.json().catch(() => ({}));
        throw new Error(body?.detail ?? `HTTP ${r.status}`);
      }
      return r.json();
    },
    // Thread and post-thread only, never qk.context: both are single-page
    // queries, safe to refetch, while replaying the context chain drops every
    // page after a before-page. The mutation knows the reacted post, never its
    // root, so post-thread invalidation goes by prefix (qk.postThreads), not a
    // specific qk.postThread key.
    onSettled: (_d, _e, input) => {
      qc.invalidateQueries({ queryKey: qk.thread(input.cardId) });
      qc.invalidateQueries({ queryKey: qk.postThreads(input.cardId) });
    },
  });
}

export function useRemoveReaction() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: ReactionMutationInput) => {
      const r = await fetch(
        `/api/cards/${input.cardId}/reactions/${input.postId}/${encodeURIComponent(input.emoji)}`,
        { method: 'DELETE', credentials: 'include' },
      );
      if (!r.ok && r.status !== 204) {
        const body = await r.json().catch(() => ({}));
        throw new Error(body?.detail ?? `HTTP ${r.status}`);
      }
    },
    // Thread and post-thread only, never qk.context - see useAddReaction.
    onSettled: (_d, _e, input) => {
      qc.invalidateQueries({ queryKey: qk.thread(input.cardId) });
      qc.invalidateQueries({ queryKey: qk.postThreads(input.cardId) });
    },
  });
}
