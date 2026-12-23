/**
 * Promoting one unread Mattermost message onto a list. The card lists are the
 * ones that change, so those are what this invalidates - the Postvak row the
 * message sits in is untouched by it.
 */
import { useMutation, useQueryClient } from '@tanstack/vue-query';

import type { PromoteRequest, PromoteResponse } from '../types/api';
import { api } from './client';
import { qk } from './hooks';

export type PromoteDestination =
  | { track: 'todo'; stage: 'doe-nu' | 'backlog' }
  | { track: 'reading_list'; stage?: never };

export interface PromoteVars {
  accountId: string;
  channelId: string;
  postId: string;
  destination: PromoteDestination;
  /** Future ISO timestamp for the bubble-up destination; task list only. */
  bubbleUpAt?: string;
}

/** `stage` belongs to the task list and only to it: sending one along with
 *  `reading_list` is a 422, not an ignored field. Same for `bubbleUpAt`. */
export function usePromotePost() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (v: PromoteVars) => {
      const body: PromoteRequest = {
        account_id: v.accountId,
        channel_id: v.channelId,
        post_id: v.postId,
        track: v.destination.track,
        ...(v.destination.track === 'todo' ? { stage: v.destination.stage } : {}),
        ...(v.bubbleUpAt ? { bubble_up_at: v.bubbleUpAt } : {}),
      };
      // Reads the post from Mattermost first: a dead token there answers 401,
      // which is not an ended Waggle session.
      return api.post<PromoteResponse>('/api/cards/from-post', body, { skipAuthRedirect: true });
    },
    onSuccess: () => {
      client.invalidateQueries({ queryKey: qk.cards });
      client.invalidateQueries({ queryKey: qk.readingList });
    },
  });
}
