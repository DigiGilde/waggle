/**
 * What ReplyComposer answers: a saved card, or a bare Mattermost post in the
 * Postvak. Everything that differs between the two lives here, so the composer
 * itself - drafts, attachments, the undo window, the schedule panel - is one
 * implementation rather than two that drift.
 *
 * The `use*` members are called inside ReplyComposer's own setup, so they may
 * use composables and query hooks; the factories below must not.
 */
import { computed, type ComputedRef, type Ref } from 'vue';
import { useQueryClient } from '@tanstack/vue-query';

import { useCancelCleanup, useCreateReply, usePatchCard } from '../../api/hooks';
import { fetchChannelCandidates, fetchChannelMentionCandidates } from '../../api/mmCompose';
import {
  useCreateNewMessageScheduled,
  useCreateScheduled,
  useDeleteDraft,
  useSendMessage,
  type PostvakReplyDraftTarget,
} from '../../api/outgoingPosts';
import { useCreatePostvakReply, useCreatePostvakReplyScheduled } from '../../api/postvakReply';
import { unreadQk } from '../../api/unread';
import { api } from '../../api/client';
import { channelTargetFromContent, type ChannelTarget } from '../../lib/channelLabel';
import { scheduleCleanupNotification } from '../../lib/cleanupNotification';
import { postvakReplyKey } from '../../lib/delayedDiscard';
import { useServerDraftSync } from '../../composables/useServerDraftSync';
import type {
  Card,
  CardContent,
  ChannelCandidate,
  ChannelSource,
  MentionCandidate,
  MentionCandidatesResponse,
  MentionSource,
  OutgoingDestination,
  OutgoingFile,
} from '../../types/api';

export interface ReplySendArgs {
  message: string;
  fileRefs: string[];
  idempotencyKey: string;
  destination: OutgoingDestination;
}

export interface ReplyScheduleArgs extends ReplySendArgs {
  scheduledAt: string;
  abortOnThreadChange: boolean;
  markDoneOnSend: boolean;
}

/** The server-side mirror of the concept, where the target has one. */
export interface ReplyDraftStore {
  /** Last mirror failure; a target without a mirror stays null. */
  error: Ref<string | null>;
  /** When something is stored server-side. Null means there is nothing to
   *  clean up when the composer is emptied. */
  savedAt: Ref<string | null>;
  /** Sent or scheduled: drop the pending save so it cannot resurrect the row. */
  markConsumed: () => void;
  /** Delete the stored concept. */
  discard: () => void;
}

export interface ReplyDraftSeed {
  text: Ref<string>;
  fileRefs: Ref<string[]>;
  onTextLoaded: (content: string) => void;
  onFilesLoaded: (files: OutgoingFile[]) => void;
}

export interface ReplySender {
  send: (args: ReplySendArgs) => Promise<unknown>;
  schedule: (args: ReplyScheduleArgs) => Promise<unknown>;
  isScheduling: Ref<boolean>;
  /** Runs after a send the user asked to complete the card with. */
  complete: () => void;
}

/** Which of the schedule panel's options a surface can honour. An option that
 *  is off is not drawn at all, rather than drawn and ignored. */
export interface ReplyScheduleOptions {
  /** The thread/channel radio pair. Off for a message that answers nothing. */
  destination: boolean;
  /** "Annuleer als de thread verandert". Off where nothing anchors the
   *  comparison: a message that answers no thread has none. */
  abortOnThreadChange: boolean;
  /** Wording of "Markeer kaart als ... na verzenden"; null draws no box. */
  completion: 'voltooid' | 'gelezen' | null;
}

/** A message that answers nothing: only the presets, no destination pair. */
export const SCHEDULE_ONLY: ReplyScheduleOptions = {
  destination: false,
  abortOnThreadChange: false,
  completion: null,
};

export interface ReplyTarget {
  /** Identity for the local draft, the undo-window key and idempotency. */
  key: string;
  /** Keep a copy of what is typed in localStorage under `key`. Off where `key`
   *  does not name one stored concept, or the copy could seed the wrong one. */
  keepLocalCopy: boolean;
  accessibleLabel: string;
  placeholder: string;
  options: ReplyScheduleOptions;
  /** The card whose queued posts show above the editor; null draws no strip. */
  queueCardId: string | null;
  /** A getter, not a value: the card's content resolves after the first render. */
  channelTarget: () => ChannelTarget | null;
  useTypeahead: () => {
    mentions: ComputedRef<MentionSource>;
    channels: ComputedRef<ChannelSource>;
  };
  useDraftStore: (seed: ReplyDraftSeed) => ReplyDraftStore;
  useSender: () => ReplySender;
}

export interface CardReplyTargetArgs {
  cardId: string;
  /** Getters: both change under the composer while it is open. */
  card: () => Card | null | undefined;
  cardContent: () => CardContent | null | undefined;
  track?: 'todo' | 'reading_list';
  accountId?: string | null;
}

/** @-mention and ~channel candidates scoped to a card's own channel. */
export function useCardTypeahead(
  cardId: string,
  accountId: string | null,
): { mentions: ComputedRef<MentionSource>; channels: ComputedRef<ChannelSource> } {
  // Resolve through the query cache so repeated triggers in one session
  // (1s staleTime) skip extra MM round-trips.
  const queryClient = useQueryClient();
  function fetchCandidates(query: string, kind?: 'channel') {
    return queryClient.fetchQuery({
      queryKey: ['mention-candidates', cardId, kind ?? 'user', query] as const,
      queryFn: () =>
        api.post<MentionCandidatesResponse>(
          `/api/mm/cards/${cardId}/mention-candidates`,
          { q: query, kind },
          { skipAuthRedirect: true },
        ),
      staleTime: 1_000,
      retry: false,
    });
  }
  return {
    // Mentions are scoped to the card's own channel.
    mentions: computed<MentionSource>(() => ({
      fetch: async (q: string): Promise<MentionCandidate[]> => (await fetchCandidates(q)).users,
      accountId,
    })),
    channels: computed<ChannelSource>(() => ({
      fetch: async (q: string): Promise<ChannelCandidate[]> =>
        (await fetchCandidates(q, 'channel')).channels,
    })),
  };
}

export function cardReplyTarget(args: CardReplyTargetArgs): ReplyTarget {
  const { cardId } = args;
  return {
    key: `card:${cardId}`,
    keepLocalCopy: true,
    accessibleLabel: 'Antwoord',
    placeholder: 'Reageer op dit bericht...',
    options: {
      destination: true,
      abortOnThreadChange: true,
      completion: args.track === 'reading_list' ? 'gelezen' : 'voltooid',
    },
    queueCardId: cardId,
    // Gated on channel_id, not on the slug: the id is what the backend posts to
    // (409 without one), and the slug is only ever a label.
    channelTarget: () => {
      const card = args.card();
      if (card?.source !== 'mattermost') return null;
      const sd = card.source_data;
      if (!sd.channel_id) return null;
      return (
        channelTargetFromContent(args.cardContent(), sd.channel_name) ?? { kind: 'channel', name: '' }
      );
    },
    useTypeahead: () => useCardTypeahead(cardId, args.accountId ?? null),
    useDraftStore(seed) {
      const deleteDraft = useDeleteDraft();
      const sync = useServerDraftSync(
        { cardId },
        seed.text,
        seed.onTextLoaded,
        seed.fileRefs,
        seed.onFilesLoaded,
      );
      return {
        error: sync.error,
        savedAt: sync.savedAt,
        markConsumed: sync.markConsumed,
        discard: () => deleteDraft.mutate(cardId),
      };
    },
    useSender() {
      const createReply = useCreateReply();
      const createScheduled = useCreateScheduled();
      const patchCard = usePatchCard();
      const cancelCleanup = useCancelCleanup();
      return {
        send: (a) =>
          createReply.mutateAsync({
            cardId,
            message: a.message,
            fileRefs: a.fileRefs,
            idempotencyKey: a.idempotencyKey,
            destination: a.destination,
          }),
        schedule: (a) =>
          createScheduled.mutateAsync({
            cardId,
            content: a.message,
            scheduledAt: a.scheduledAt,
            abortOnThreadChange: a.abortOnThreadChange,
            markCardDoneOnSend: a.markDoneOnSend,
            fileRefs: a.fileRefs,
            idempotencyKey: a.idempotencyKey,
            destination: a.destination,
          }),
        isScheduling: createScheduled.isPending,
        // The same two calls CardActions' Voltooi/Gelezen button makes, so the
        // undo window and the Mattermost unsave behind it behave identically.
        // The card is read now rather than snapshotted at send time: it may have
        // been completed by hand during the undo window.
        complete: () => {
          const card = args.card();
          if (!card || card.completed_at !== null) return;
          patchCard.mutate({ id: card.id, completed_at: new Date().toISOString() });
          scheduleCleanupNotification({
            card,
            message: card.track === 'reading_list' ? 'Gelezen' : 'Voltooid',
            cancel: (id) => cancelCleanup.mutateAsync(id),
          });
        },
      };
    },
  };
}

export interface PostReplyTargetArgs {
  accountId: string;
  channelId: string;
  postId: string;
  /** Named in the editor's accessible name, so a screen reader hears who is
   *  being answered - the composer sits between messages that look alike. */
  authorName: string;
  /** The row's channel, for the "in kanaal" option; null disables it. */
  channelTarget: ChannelTarget | null;
  /** Invalidated after a send so the new reply joins the thread it answers. */
  threadId?: string | null;
  /** The thread the concept belongs to, and the labels Concepten draws it with. */
  draft: Omit<PostvakReplyDraftTarget, 'accountId' | 'channelId'>;
  /** The concept to continue, from Concepten. Without it the composer takes the
   *  thread's newest concept, or starts one. */
  draftId?: string | null;
}

export function postReplyTarget(args: PostReplyTargetArgs): ReplyTarget {
  const { accountId, channelId, postId } = args;
  const draftTarget: PostvakReplyDraftTarget = { accountId, channelId, ...args.draft };
  return {
    key: postvakReplyKey(accountId, args.draft.rootId),
    // A thread may hold several concepts, so a copy kept per thread could put
    // one concept's text in another; the server copy is the only one.
    keepLocalCopy: false,
    accessibleLabel: `Antwoord aan ${args.authorName}`,
    placeholder: 'Schrijf een antwoord...',
    options: { destination: true, abortOnThreadChange: true, completion: null },
    queueCardId: null,
    channelTarget: () => args.channelTarget,
    useTypeahead() {
      const queryClient = useQueryClient();
      return {
        mentions: computed<MentionSource>(() => ({
          fetch: (q: string) =>
            queryClient.fetchQuery({
              queryKey: ['channel-mention-candidates', accountId, channelId, q] as const,
              queryFn: () => fetchChannelMentionCandidates(accountId, channelId, q),
              staleTime: 1_000,
              retry: false,
            }),
          accountId,
        })),
        channels: computed<ChannelSource>(() => ({
          fetch: (q: string) =>
            queryClient.fetchQuery({
              queryKey: ['channel-candidates', accountId, channelId, q] as const,
              queryFn: () => fetchChannelCandidates(accountId, channelId, q),
              staleTime: 1_000,
              retry: false,
            }),
        })),
      };
    },
    // Kept on the server rather than in the row: marking the message read
    // closes the row, and the concept has to outlive it (Concepten reopens it).
    useDraftStore(seed) {
      const sync = useServerDraftSync(
        { reply: draftTarget, draftId: args.draftId ?? null },
        seed.text,
        seed.onTextLoaded,
        seed.fileRefs,
        seed.onFilesLoaded,
      );
      return {
        error: sync.error,
        savedAt: sync.savedAt,
        markConsumed: sync.markConsumed,
        discard: sync.remove,
      };
    },
    useSender() {
      const queryClient = useQueryClient();
      const createReply = useCreatePostvakReply();
      const createScheduled = useCreatePostvakReplyScheduled();
      // 'in kanaal' is the same choice a card reply offers: post beside the
      // thread rather than in it. There is no root to carry then, so it takes
      // the ordinary new-message routes instead of the reply ones.
      const sendToChannel = useSendMessage();
      const scheduleToChannel = useCreateNewMessageScheduled();
      function invalidate(): void {
        void queryClient.invalidateQueries({ queryKey: ['outgoing'] });
        if (args.threadId) {
          void queryClient.invalidateQueries({
            queryKey: unreadQk.threadPosts(accountId, args.threadId),
          });
        }
        void queryClient.invalidateQueries({
          queryKey: unreadQk.channelPosts(accountId, channelId),
        });
      }
      return {
        send: async (a) => {
          const res =
            a.destination === 'channel'
              ? await sendToChannel.mutateAsync({
                  accountId,
                  channelId,
                  content: a.message,
                  fileRefs: a.fileRefs,
                  pendingPostId: a.idempotencyKey,
                })
              : await createReply.mutateAsync({
                  accountId,
                  channelId,
                  postId,
                  message: a.message,
                  fileRefs: a.fileRefs,
                  idempotencyKey: a.idempotencyKey,
                });
          invalidate();
          return res;
        },
        schedule: (a) =>
          a.destination === 'channel'
            ? scheduleToChannel.mutateAsync({
                accountId,
                channelId,
                content: a.message,
                fileRefs: a.fileRefs,
                idempotencyKey: a.idempotencyKey,
                scheduledAt: a.scheduledAt,
              })
            : createScheduled.mutateAsync({
                accountId,
                channelId,
                postId,
                message: a.message,
                fileRefs: a.fileRefs,
                idempotencyKey: a.idempotencyKey,
                scheduledAt: a.scheduledAt,
                abortOnThreadChange: a.abortOnThreadChange,
              }),
        isScheduling: computed(
          () => createScheduled.isPending.value || scheduleToChannel.isPending.value,
        ),
        complete: () => {},
      };
    },
  };
}
