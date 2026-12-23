/**
 * What ReplyComposer writes to: a saved card, a bare Mattermost post in the
 * Postvak, or a channel that gets a message of its own. Everything that differs
 * between them lives here, so the composer itself - drafts, attachments, the
 * undo window, the schedule panel - is one implementation rather than several
 * that drift.
 *
 * The `use*` members are called inside ReplyComposer's own setup, so they may
 * use composables and query hooks; the factories below must not.
 */
import { computed, ref, toValue, watch, type ComputedRef, type MaybeRefOrGetter, type Ref } from 'vue';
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
import {
  channelTargetFromContent,
  channelTargetParts,
  type ChannelTarget,
} from '../../lib/channelLabel';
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
  /** Something the store has to tell the writer, on the composer's error line. */
  notice?: Ref<string | null>;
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
  /** "Houd tegen als het gesprek verandert". Off for a message of its own in a
   *  channel: unrelated posts there would hold nearly every one. */
  abortOnThreadChange: boolean;
  /** Wording of "Markeer kaart als ... na verzenden"; null draws no box. */
  completion: 'voltooid' | 'gelezen' | null;
}

/** A message that answers nothing, in a channel: only the presets. */
export const SCHEDULE_ONLY: ReplyScheduleOptions = {
  destination: false,
  abortOnThreadChange: false,
  completion: null,
};

/** A message that answers nothing, in a direct or group message: the
 *  conversation itself can still move on. */
export const CONVERSATION_SCHEDULE: ReplyScheduleOptions = {
  ...SCHEDULE_ONLY,
  abortOnThreadChange: true,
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
  /** Raised as a notification when a send fails after the composer is gone.
   *  For a target whose only copy of the text is the local one: nothing else
   *  tells the writer that the message did not go out. */
  failedSendNotice?: string;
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
  /** Leave "in kanaal" out, for a place that would not show such a message. */
  threadOnly?: boolean;
}

/** @-mention and ~channel candidates scoped to one channel. Read when asked for,
 *  since a new message can still change its server and channel. Without a channel
 *  there is nobody to mention, but ~channel spans every team and still works. */
export function useChannelTypeahead(
  accountId: MaybeRefOrGetter<string | null>,
  channelId: MaybeRefOrGetter<string | null>,
): { mentions: ComputedRef<MentionSource>; channels: ComputedRef<ChannelSource> } {
  const queryClient = useQueryClient();
  async function fetchMentions(q: string): Promise<MentionCandidate[]> {
    const account = toValue(accountId);
    const channel = toValue(channelId);
    if (!account || !channel) return [];
    return queryClient.fetchQuery({
      queryKey: ['channel-mention-candidates', account, channel, q] as const,
      queryFn: () => fetchChannelMentionCandidates(account, channel, q),
      staleTime: 1_000,
      retry: false,
    });
  }
  async function fetchChannels(q: string): Promise<ChannelCandidate[]> {
    const account = toValue(accountId);
    const channel = toValue(channelId);
    if (!account) return [];
    return queryClient.fetchQuery({
      queryKey: ['channel-candidates', account, channel, q] as const,
      queryFn: () => fetchChannelCandidates(account, channel, q),
      staleTime: 1_000,
      retry: false,
    });
  }
  return {
    mentions: computed<MentionSource>(() => ({
      fetch: fetchMentions,
      accountId: toValue(accountId),
    })),
    channels: computed<ChannelSource>(() => ({ fetch: fetchChannels })),
  };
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
    options: { destination: !args.threadOnly, abortOnThreadChange: true, completion: null },
    queueCardId: null,
    channelTarget: () => args.channelTarget,
    useTypeahead: () => useChannelTypeahead(accountId, channelId),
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
                abortOnThreadChange: a.abortOnThreadChange,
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

export interface ChannelMessageTargetArgs {
  accountId: string;
  channelId: string;
  /** Named in the editor's accessible name. */
  channelTarget: ChannelTarget;
}

/** The undo-window key of a channel's own message field. */
export function channelMessageKey(accountId: string, channelId: string): string {
  return `channel:${accountId}:${channelId}`;
}

// Under the reply-draft prefix, so signing out sweeps it with the texts.
const UNKEPT_FILES_PREFIX = 'waggle:draft:reply:files:';

/** Attachments of a target without a stored concept live in the composer
 *  alone. This remembers that there were some, so the composer can say so on
 *  return instead of showing the text as if it were the whole message. */
function useUnkeptFilesNotice(
  key: string,
  fileRefs: Ref<string[]>,
): { notice: Ref<string | null>; forget: () => void } {
  const storageKey = `${UNKEPT_FILES_PREFIX}${key}`;
  function forget(): void {
    try {
      window.localStorage.removeItem(storageKey);
    } catch {
      // Private mode: nothing was stored either.
    }
  }
  let lost = 0;
  try {
    lost = Number(window.localStorage.getItem(storageKey)) || 0;
  } catch {
    // Private mode.
  }
  forget();
  const notice = ref<string | null>(null);
  if (lost === 1) notice.value = 'De bijlage is niet bewaard. Voeg die opnieuw toe.';
  if (lost > 1) notice.value = 'De bijlagen zijn niet bewaard. Voeg ze opnieuw toe.';
  watch(fileRefs, (refs) => {
    if (refs.length === 0) {
      forget();
      return;
    }
    notice.value = null;
    try {
      window.localStorage.setItem(storageKey, String(refs.length));
    } catch {
      // Private mode: the notice is lost with the attachments.
    }
  });
  return { notice, forget };
}

/** A message of its own in a channel or conversation: it answers nothing. */
export function channelMessageTarget(args: ChannelMessageTargetArgs): ReplyTarget {
  const { accountId, channelId } = args;
  const where = channelTargetParts(args.channelTarget);
  const key = channelMessageKey(accountId, channelId);
  return {
    key,
    // No concept is stored for this target, so the local copy is the only one.
    keepLocalCopy: true,
    accessibleLabel: where?.name ? `Bericht ${where.lead} ${where.name}` : 'Bericht',
    placeholder: 'Schrijf een bericht...',
    options: args.channelTarget.kind === 'channel' ? SCHEDULE_ONLY : CONVERSATION_SCHEDULE,
    queueCardId: null,
    channelTarget: () => null,
    failedSendNotice: where?.name
      ? `Verzenden ${where.lead} ${where.name} is mislukt. Je tekst staat daar nog in het berichtveld.`
      : 'Verzenden is mislukt. Je tekst staat nog in het berichtveld.',
    useTypeahead: () => useChannelTypeahead(accountId, channelId),
    useDraftStore(seed) {
      const files = useUnkeptFilesNotice(key, seed.fileRefs);
      return {
        error: ref(null),
        savedAt: ref(null),
        markConsumed: files.forget,
        discard: files.forget,
        notice: files.notice,
      };
    },
    useSender() {
      const queryClient = useQueryClient();
      const sendMessage = useSendMessage();
      const createScheduled = useCreateNewMessageScheduled();
      return {
        send: async (a) => {
          const res = await sendMessage.mutateAsync({
            accountId,
            channelId,
            content: a.message,
            fileRefs: a.fileRefs,
            pendingPostId: a.idempotencyKey,
          });
          // All of it: Mattermost marks a channel read for who writes in it.
          void queryClient.invalidateQueries({ queryKey: unreadQk.unread(accountId) });
          return res;
        },
        schedule: (a) =>
          createScheduled.mutateAsync({
            accountId,
            channelId,
            content: a.message,
            fileRefs: a.fileRefs,
            idempotencyKey: a.idempotencyKey,
            scheduledAt: a.scheduledAt,
            abortOnThreadChange: a.abortOnThreadChange,
          }),
        isScheduling: createScheduled.isPending,
        complete: () => {},
      };
    },
  };
}
