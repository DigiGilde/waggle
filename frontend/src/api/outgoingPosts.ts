/**
 * Vue-Query hooks for drafts, scheduled posts, and outgoing-file uploads.
 *
 * Server-side draft persistence (replaces useReplyDraft's LocalStorage). Files
 * upload immediately to the server (returning a `ref`) so they survive page
 * reloads even before the draft / scheduled-post is finalized.
 */
import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseQueryReturnType,
} from '@tanstack/vue-query';

import type {
  Draft,
  DraftList,
  OutgoingFile,
  ScheduledPost,
  ScheduledPostList,
} from '../types/api';
import { ApiError, api } from './client';

export const outgoingQk = {
  draft: (cardId: string) => ['outgoing', 'draft', cardId] as const,
  drafts: ['outgoing', 'drafts'] as const,
  cardScheduled: (cardId: string) => ['outgoing', 'card-scheduled', cardId] as const,
  topLevel: (state: string | undefined) => ['outgoing', 'list', state ?? 'all'] as const,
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
}

export function useSaveDraft() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ cardId, content, fileRefs }: SaveDraftArgs) =>
      api.put<Draft>(`/api/cards/${cardId}/draft`, {
        content,
        file_refs: fileRefs,
      }),
    onSuccess: (data) => {
      qc.setQueryData(outgoingQk.draft(data.card_id), data);
    },
  });
}

export function useDeleteDraft() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (cardId: string) => api.delete<void>(`/api/cards/${cardId}/draft`),
    onSuccess: (_d, cardId) => {
      qc.setQueryData(outgoingQk.draft(cardId), null);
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
    }: CreateScheduledArgs) =>
      api.post<ScheduledPost>(`/api/cards/${cardId}/scheduled-posts`, {
        content,
        scheduled_at: scheduledAt,
        abort_on_thread_change: abortOnThreadChange,
        mark_card_done_on_send: markCardDoneOnSend,
        file_refs: fileRefs,
        sequence,
        idempotency_key: idempotencyKey,
      }),
    onSuccess: (data) => {
      qc.invalidateQueries({ queryKey: outgoingQk.cardScheduled(data.card_id) });
      qc.invalidateQueries({ queryKey: ['outgoing', 'list'] });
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

export function useWipeDone() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post<{ deleted: number }>('/api/scheduled-posts/wipe-done'),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['outgoing'] });
    },
  });
}
