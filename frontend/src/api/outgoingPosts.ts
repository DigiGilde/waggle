/**
 * Vue-Query hooks for drafts, scheduled posts, and outgoing-file uploads.
 *
 * Server-side draft persistence (replaces useReplyDraft's LocalStorage). Files
 * upload immediately to the server (returning a `ref`) so they survive page
 * reloads even before the draft / scheduled-post is finalized.
 */
import { computed, type Ref } from 'vue';

import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseQueryReturnType,
} from '@tanstack/vue-query';

import type {
  ChannelType,
  Draft,
  DraftList,
  MessageSentResponse,
  NewMessageDraft,
  OutgoingDestination,
  OutgoingFile,
  ScheduledPost,
  ScheduledPostList,
} from '../types/api';
import { ApiError, api } from './client';

export const outgoingQk = {
  draft: (cardId: string) => ['outgoing', 'draft', cardId] as const,
  replyDraft: (accountId: string, rootId: string, draftId: string | null) =>
    ['outgoing', 'reply-draft', accountId, rootId, draftId ?? 'newest'] as const,
  drafts: ['outgoing', 'drafts'] as const,
  cardScheduled: (cardId: string) => ['outgoing', 'card-scheduled', cardId] as const,
  topLevel: (state: string | undefined) => ['outgoing', 'list', state ?? 'all'] as const,
  newMessageDraft: ['outgoing', 'new-message-draft'] as const,
  outbox: ['outgoing', 'outbox'] as const,
};

// ---------- Drafts -------------------------------------------------------

export function useDraft(cardId: string | null): UseQueryReturnType<Draft | null, Error> {
  return useQuery({
    queryKey: outgoingQk.draft(cardId ?? ''),
    enabled: !!cardId,
    // Backend returns 200 + null when the card has no draft (not 404), so no
    // special-case is needed here. 404 still bubbles up as a real error
    // (unknown card, ownership-check failed).
    queryFn: () => api.get<Draft | null>(`/api/cards/${cardId}/draft`),
    staleTime: 5_000,
  });
}

export interface SaveDraftArgs {
  cardId: string;
  content: string;
  fileRefs: string[];
  keepalive?: boolean;
}

export function useSaveDraft() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ cardId, content, fileRefs, keepalive }: SaveDraftArgs) =>
      api.put<Draft>(
        `/api/cards/${cardId}/draft`,
        { content, file_refs: fileRefs },
        { keepalive },
      ),
    onSuccess: (data, { cardId }) => {
      qc.setQueryData(outgoingQk.draft(cardId), data);
      // Card drafts also show on the Concepten page.
      qc.invalidateQueries({ queryKey: outgoingQk.drafts });
    },
  });
}

export function useDeleteDraft() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (cardId: string) => api.delete<void>(`/api/cards/${cardId}/draft`),
    onSuccess: (_d, cardId) => {
      qc.setQueryData(outgoingQk.draft(cardId), null);
      // Returned, so mutateAsync resolves only once the list has caught up: the
      // discard drops its row-hiding marker the moment the mutation settles.
      return qc.invalidateQueries({ queryKey: outgoingQk.drafts });
    },
  });
}

/** The thread a Postvak reply answers, and the labels Concepten draws it with. */
export interface PostvakReplyDraftTarget {
  accountId: string;
  channelId: string;
  rootId: string;
  channelType: ChannelType | null;
  channelDisplayName: string | null;
  teamDisplayName: string | null;
}

/** One concept of a reply: the one with `draftId`, or else the thread's newest.
 *  A thread may hold several; this round the Postvak shows one per thread. */
export function usePostvakReplyDraft(
  target: PostvakReplyDraftTarget,
  draftId: string | null,
): UseQueryReturnType<Draft | null, Error> {
  return useQuery({
    queryKey: outgoingQk.replyDraft(target.accountId, target.rootId, draftId),
    queryFn: async () => {
      if (draftId) return api.get<Draft>(`/api/mm/reply-drafts/${encodeURIComponent(draftId)}`);
      const list = await api.get<DraftList>(
        `/api/mm/reply-drafts?account_id=${encodeURIComponent(target.accountId)}&root_id=${encodeURIComponent(target.rootId)}`,
      );
      return list.items[0] ?? null;
    },
    staleTime: 5_000,
  });
}

/** A composer that opens again reads its concept from the cache: left at what
 *  the first open found (often nothing), it would start a second concept. */
function cacheReplyDraft(
  qc: ReturnType<typeof useQueryClient>,
  target: PostvakReplyDraftTarget,
  saved: Draft,
): void {
  // A save moves the concept to the top of its thread, so it is the newest too.
  qc.setQueryData(outgoingQk.replyDraft(target.accountId, target.rootId, null), saved);
  qc.setQueryData(outgoingQk.replyDraft(target.accountId, target.rootId, saved.id), saved);
}

export function useCreatePostvakReplyDraft() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ target, content, fileRefs, keepalive }: {
      target: PostvakReplyDraftTarget;
      content: string;
      fileRefs: string[];
      keepalive?: boolean;
    }) =>
      api.post<Draft>(
        '/api/mm/reply-drafts',
        {
          account_id: target.accountId,
          channel_id: target.channelId,
          root_id: target.rootId,
          content,
          file_refs: fileRefs,
          channel_type: target.channelType,
          channel_display_name: target.channelDisplayName,
          team_display_name: target.teamDisplayName,
        },
        { keepalive },
      ),
    onSuccess: (saved, { target }) => {
      cacheReplyDraft(qc, target, saved);
      void qc.invalidateQueries({ queryKey: outgoingQk.drafts });
    },
  });
}

export function useUpdatePostvakReplyDraft() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, content, fileRefs, keepalive }: {
      id: string;
      target: PostvakReplyDraftTarget;
      content: string;
      fileRefs: string[];
      keepalive?: boolean;
    }) =>
      api.put<Draft>(
        `/api/mm/reply-drafts/${encodeURIComponent(id)}`,
        { content, file_refs: fileRefs },
        { keepalive },
      ),
    onSuccess: (saved, { target }) => {
      cacheReplyDraft(qc, target, saved);
      void qc.invalidateQueries({ queryKey: outgoingQk.drafts });
    },
  });
}

export function useDeletePostvakReplyDraft() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.delete<void>(`/api/mm/reply-drafts/${encodeURIComponent(id)}`),
    onSuccess: () => {
      // Which concept is now its thread's newest is the server's to say.
      void qc.resetQueries({ queryKey: ['outgoing', 'reply-draft'] });
      // Returned for the same reason as useDeleteDraft's.
      return qc.invalidateQueries({ queryKey: outgoingQk.drafts });
    },
  });
}

export function useDrafts(): UseQueryReturnType<DraftList, Error> {
  return useQuery({
    queryKey: outgoingQk.drafts,
    queryFn: () => api.get<DraftList>('/api/drafts'),
    staleTime: 10_000,
  });
}

// ---------- File uploads -------------------------------------------------

/**
 * Upload a single file. Multipart form-data, no JSON body. We bypass the
 * shared api.* wrapper (it sets JSON content-type) and call fetch directly.
 */
export async function uploadOutgoingFile(file: File): Promise<OutgoingFile> {
  const fd = new FormData();
  fd.append('file', file);
  const r = await fetch('/api/outgoing-files', {
    method: 'POST',
    credentials: 'include',
    body: fd,
  });
  let body: unknown;
  try {
    body = await r.json();
  } catch {
    body = null;
  }
  if (!r.ok) {
    const detail =
      body && typeof body === 'object' && 'detail' in body
        ? String((body as { detail: unknown }).detail)
        : r.status === 413
          ? 'Dit bestand is te groot.'
          : `HTTP ${r.status}`;
    throw new ApiError(r.status, body, detail);
  }
  // A 2xx without a usable ref would surface as a "done" chip that silently drops
  // out of every send (the ref filter skips it); treat it as an upload failure.
  if (!body || typeof body !== 'object' || typeof (body as { ref?: unknown }).ref !== 'string') {
    throw new ApiError(r.status, body, 'Upload gaf geen bruikbare verwijzing terug');
  }
  return body as OutgoingFile;
}

export function useDeleteOutgoingFile() {
  return useMutation({
    mutationFn: (ref: string) => api.delete<void>(`/api/outgoing-files/${ref}`),
  });
}

// ---------- Scheduled posts ----------------------------------------------

export interface CreateScheduledArgs {
  cardId: string;
  content: string;
  scheduledAt: string; // ISO-8601
  abortOnThreadChange: boolean;
  markCardDoneOnSend: boolean;
  fileRefs: string[];
  sequence?: number;
  idempotencyKey?: string;
  destination?: OutgoingDestination;
}

export function useCreateScheduled() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      cardId,
      content,
      scheduledAt,
      abortOnThreadChange,
      markCardDoneOnSend,
      fileRefs,
      sequence = 0,
      idempotencyKey,
      destination,
    }: CreateScheduledArgs) =>
      api.post<ScheduledPost>(`/api/cards/${cardId}/scheduled-posts`, {
        content,
        scheduled_at: scheduledAt,
        abort_on_thread_change: abortOnThreadChange,
        mark_card_done_on_send: markCardDoneOnSend,
        file_refs: fileRefs,
        sequence,
        idempotency_key: idempotencyKey,
        destination,
      }),
    onSuccess: () => {
      // Whole prefix (like cancel/patch/sendNow/wipe): the new row must also
      // reach the outbox page and the per-card list, not just ['outgoing','list'].
      qc.invalidateQueries({ queryKey: ['outgoing'] });
    },
  });
}

export function useScheduledPosts(state?: 'pending' | 'cancelled' | 'failed' | 'sent' | 'all') {
  return useQuery({
    queryKey: outgoingQk.topLevel(state),
    queryFn: () =>
      api.get<ScheduledPostList>(
        state ? `/api/scheduled-posts?state=${state}` : '/api/scheduled-posts',
      ),
    staleTime: 10_000,
    refetchInterval: 30_000,
  });
}

// `state=everything` returns every non-draft state including `sent`,
// distinct from `state=all` (which excludes `sent`).
export function useOutbox(): UseQueryReturnType<ScheduledPostList, Error> {
  return useQuery({
    queryKey: outgoingQk.outbox,
    queryFn: () =>
      api.get<ScheduledPostList>('/api/scheduled-posts?state=everything'),
    staleTime: 10_000,
  });
}

export function useScheduledPostsForCard(cardId: string | null) {
  return useQuery({
    queryKey: outgoingQk.cardScheduled(cardId ?? ''),
    enabled: !!cardId,
    queryFn: () =>
      api.get<ScheduledPostList>(`/api/cards/${cardId}/scheduled-posts`),
    staleTime: 10_000,
  });
}

export function useCancelScheduled() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.delete<void>(`/api/scheduled-posts/${id}`),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['outgoing'] });
    },
  });
}

export interface PatchScheduledArgs {
  id: string;
  content?: string;
  scheduledAt?: string;
  sequence?: number;
  fileRefs?: string[];
  abortOnThreadChange?: boolean;
}

export function usePatchScheduled() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      id,
      content,
      scheduledAt,
      sequence,
      fileRefs,
      abortOnThreadChange,
    }: PatchScheduledArgs) =>
      api.patch<ScheduledPost>(`/api/scheduled-posts/${id}`, {
        content,
        scheduled_at: scheduledAt,
        sequence,
        file_refs: fileRefs,
        abort_on_thread_change: abortOnThreadChange,
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['outgoing'] });
    },
  });
}

export function useSendNow() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.post<ScheduledPost>(`/api/scheduled-posts/${id}/send-now`),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['outgoing'] });
    },
  });
}

export function useRetryScheduled() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.post<ScheduledPost>(`/api/scheduled-posts/${id}/retry`),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['outgoing'] });
    },
  });
}

export function useDismissScheduled() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.post<void>(`/api/scheduled-posts/${id}/dismiss`),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['outgoing'] });
    },
  });
}

export function useWipeDone() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post<{ deleted: number }>('/api/scheduled-posts/wipe-done'),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['outgoing'] });
    },
  });
}

// ---------- New-message composer (new message) -----------------------------

export function useNewMessageDraftById(
  id: Ref<string | null>,
): UseQueryReturnType<NewMessageDraft, Error> {
  return useQuery({
    queryKey: computed(() => [...outgoingQk.newMessageDraft, id.value] as const),
    queryFn: () => api.get<NewMessageDraft>(`/api/new-message-draft/${id.value}`),
    enabled: computed(() => !!id.value),
    staleTime: 5_000,
  });
}

export interface PutNewMessageDraftArgs {
  content: string;
  // null leaves attachments untouched, [] clears them (PATCH-under-PUT).
  fileRefs: string[] | null;
  accountId?: string | null;
  channelId?: string | null;
  channelType?: string | null;
  channelDisplayName?: string | null;
  teamDisplayName?: string | null;
  dmUserId?: string | null;
  dmDisplayName?: string | null;
}

function newMessageDraftBody(a: PutNewMessageDraftArgs) {
  return {
    content: a.content,
    file_refs: a.fileRefs,
    account_id: a.accountId,
    channel_id: a.channelId,
    channel_type: a.channelType,
    channel_display_name: a.channelDisplayName,
    team_display_name: a.teamDisplayName,
    dm_user_id: a.dmUserId,
    dm_display_name: a.dmDisplayName,
  };
}

export function useCreateNewMessageDraft() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (a: PutNewMessageDraftArgs) =>
      api.post<NewMessageDraft>('/api/new-message-draft', newMessageDraftBody(a)),
    onSuccess: (data) => {
      qc.setQueryData([...outgoingQk.newMessageDraft, data.id], data);
      // The new-message concept also shows on the Concepten (drafts) list.
      qc.invalidateQueries({ queryKey: outgoingQk.drafts });
    },
  });
}

export function useUpdateNewMessageDraft() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...a }: PutNewMessageDraftArgs & { id: string }) =>
      api.put<NewMessageDraft>(`/api/new-message-draft/${id}`, newMessageDraftBody(a)),
    onSuccess: (data) => {
      qc.setQueryData([...outgoingQk.newMessageDraft, data.id], data);
      qc.invalidateQueries({ queryKey: outgoingQk.drafts });
    },
  });
}

export function useDeleteNewMessageDraft() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.delete<void>(`/api/new-message-draft/${id}`),
    onSuccess: () => {
      // Returned: see useDeleteDraft.
      return qc.invalidateQueries({ queryKey: outgoingQk.drafts });
    },
  });
}

export interface SendMessageArgs {
  accountId: string;
  content: string;
  channelId?: string | null;
  dmUserId?: string | null;
  fileRefs: string[];
  // Client-generated id forwarded to Mattermost so a timeout-retry dedupes
  // instead of double-posting.
  pendingPostId?: string;
}

// A dead Mattermost token answers 401 on both new-message routes. That is not
// an ended Waggle session, so the composer reports it in place.
export function useSendMessage() {
  return useMutation({
    mutationFn: (a: SendMessageArgs) =>
      api.post<MessageSentResponse>(
        '/api/messages',
        {
          account_id: a.accountId,
          content: a.content,
          channel_id: a.channelId,
          dm_user_id: a.dmUserId,
          file_refs: a.fileRefs,
          pending_post_id: a.pendingPostId,
        },
        { skipAuthRedirect: true },
      ),
  });
}

export interface CreateNewMessageScheduledArgs {
  accountId: string;
  content: string;
  scheduledAt: string; // ISO-8601
  channelId?: string | null;
  dmUserId?: string | null;
  fileRefs: string[];
  sequence?: number;
  idempotencyKey?: string;
  abortOnThreadChange: boolean;
}

export function useCreateNewMessageScheduled() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (a: CreateNewMessageScheduledArgs) =>
      api.post<ScheduledPost>(
        '/api/scheduled-posts',
        {
          account_id: a.accountId,
          content: a.content,
          scheduled_at: a.scheduledAt,
          channel_id: a.channelId,
          dm_user_id: a.dmUserId,
          file_refs: a.fileRefs,
          sequence: a.sequence ?? 0,
          idempotency_key: a.idempotencyKey,
          abort_on_thread_change: a.abortOnThreadChange,
        },
        { skipAuthRedirect: true },
      ),
    onSuccess: () => {
      // Whole prefix (like cancel/patch/sendNow/wipe), so the new row also
      // reaches the outbox page. The source draft is NOT consumed here: the
      // composer deletes it by id once the schedule succeeds.
      qc.invalidateQueries({ queryKey: ['outgoing'] });
    },
  });
}

/** Keeps the runner off a queued post for 120 seconds; call again to renew. */
export async function holdScheduledForEdit(id: string): Promise<void> {
  await api.post(`/api/scheduled-posts/${id}/edit-hold`);
}

export async function releaseScheduledEditHold(id: string): Promise<void> {
  await api.delete(`/api/scheduled-posts/${id}/edit-hold`);
}
