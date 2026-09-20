/**
 * Replying to an unread Mattermost message, now or later.
 *
 * No card is involved: the backend resolves the thread root from the post being
 * answered and records the reply as a row in Uitgaande post. That root is also
 * what a scheduled reply's `abort_on_thread_change` snapshot is taken from; the
 * immediate route has nothing to abort on and refuses the flag with a 422.
 */
import { useMutation, useQueryClient } from '@tanstack/vue-query';

import type { PostvakReplyResponse, ScheduledPost } from '../types/api';
import { api } from './client';

export interface PostvakReplyInput {
  accountId: string;
  channelId: string;
  postId: string;
  message: string;
  fileRefs?: string[];
  /** Reused when the user retries the same text after a failure. */
  idempotencyKey?: string;
}

export interface PostvakReplyScheduledInput extends PostvakReplyInput {
  scheduledAt: string;
  abortOnThreadChange?: boolean;
}

function body(input: PostvakReplyInput): Record<string, unknown> {
  return {
    account_id: input.accountId,
    channel_id: input.channelId,
    post_id: input.postId,
    message: input.message,
    file_refs: input.fileRefs ?? [],
    idempotency_key: input.idempotencyKey ?? null,
  };
}

export function useCreatePostvakReply() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: PostvakReplyInput) =>
      api.post<PostvakReplyResponse>('/api/mm/reply', body(input), { skipAuthRedirect: true }),
    // The sent row belongs in Uitgaande post; nothing about cards changes.
    onSuccess: () => qc.invalidateQueries({ queryKey: ['outgoing'] }),
  });
}

export function useCreatePostvakReplyScheduled() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: PostvakReplyScheduledInput) =>
      api.post<ScheduledPost>(
        '/api/mm/reply/scheduled',
        {
          ...body(input),
          scheduled_at: input.scheduledAt,
          sequence: 0,
          abort_on_thread_change: input.abortOnThreadChange ?? false,
        },
        { skipAuthRedirect: true },
      ),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['outgoing'] }),
  });
}
