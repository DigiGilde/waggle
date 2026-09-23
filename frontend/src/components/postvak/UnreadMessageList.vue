<!--
  The messages of one expanded Postvak row - one channel, and the threads
  inside it woven into a single chronological stream - and the only place a
  read cursor moves.

  A row opens at its first unread message. Read history is on request, one
  pattern for both ledgers: "Toon eerdere berichten" at the top pages the
  channel back, and "Toon N eerdere antwoorden" in a thread block reveals the
  replies before its first unread one. A thread block's own message sits on top
  as context, unless it is itself unread in the channel: then the block stands
  in for it and it is seen-tracked like any unread message. Neither the thread's
  context nor the channel's read history can move a cursor: the first is never
  handed to `observe`, the second is ignored by `planCursors`.

  "Tot hier gelezen" is bounded by what has actually been in the viewport,
  never by the newest message we fetched: a message that arrived while the user
  was away must survive the click, on every Mattermost client. It now moves
  several cursors - the channel's plus one per thread the user met a reply
  from - and each is bounded separately, by the last item seen in that ledger
  (see lib/unreadStream.ts). When messages are left behind the button names
  them and the row stays with a smaller count - no dialog, no confirmation.

  There is no "mark everything read" control: every cursor this view moves is
  bounded by what was on screen.
-->
<script setup lang="ts">
import { computed, nextTick, onScopeDispose, ref } from 'vue';

import {
  DEFAULT_UNREAD_WINDOW,
  MAX_UNREAD_WINDOW,
  useMarkChannelRead,
  useMarkChannelReadAll,
  useMarkThreadRead,
  useUnreadChannelPosts,
  useUnreadThreadPosts,
  type PostvakRowData,
} from '../../api/unread';
import { useImageLightbox } from '../../composables/useImageLightbox';
import { useSeenMessages } from '../../composables/useSeenMessages';
import { useAccounts } from '../../api/hooks';
import { channelTargetFromPost } from '../../lib/channelLabel';
import {
  registerCardActionRunner,
  unregisterCardActionRunner,
  type CardActionRunner,
} from '../../lib/cardActionBridge';
import { isEditableTarget } from '../../lib/editableTarget';
import { postPermalink } from '../../lib/mmLinks';
import { showStatusToast } from '../../lib/statusToast';
import { formatRelative } from '../../lib/timeFormat';
import {
  buildStream,
  planCursors,
  type StreamGroup,
  type StreamSource,
} from '../../lib/unreadStream';
import type { ChannelType, ThreadMessage } from '../../types/api';
import { toastBus } from '../toast';
import ImageLightbox from '../cards/ImageLightbox.vue';
import MessageItem from '../cards/MessageItem.vue';
import Hint from '../hints/Hint.vue';
import MessageActionBar from '../messages/MessageActionBar.vue';
import EarlierButton from './EarlierButton.vue';
import MessagePromoteMenu from './MessagePromoteMenu.vue';
import ReplyComposer from '../composer/ReplyComposer.vue';
import { postvakReactionTarget } from '../composer/reactionTarget';
import { postReplyTarget } from '../composer/replyTarget';

const props = defineProps<{
  row: PostvakRowData;
  /** First-run tour coach-mark on "Tot hier gelezen" - only ever set on the first row. */
  doneHintActive?: boolean;
}>();

const emit = defineEmits<{ doneHintClose: [reason: string] }>();

const EARLIER_STEP = 20;
const LATER_STEP = 30;
const window_ = ref({ ...DEFAULT_UNREAD_WINDOW });

const threadIds = computed(() => props.row.threads.map((t) => t.id));

const channelPosts = useUnreadChannelPosts(
  () => props.row.accountId,
  () => props.row.channel_id,
  window_,
);
const threadPosts = useUnreadThreadPosts(
  () => props.row.accountId,
  () => props.row.channel_id,
  threadIds,
);

const isLoading = computed(() => channelPosts.isLoading.value || threadPosts.value.isLoading);
const isError = computed(() => channelPosts.isError.value);
const isFetching = computed(() => channelPosts.isFetching.value);
/** A thread that will not load is said out loud: its replies are missing from
 *  the stream, and its cursor stays where it is. */
const failedThreads = computed(() => threadPosts.value.failedCount);

/** The two ledgers, side by side. A reply the channel window also carries
 *  belongs to the thread: that is where its read cursor lives. */
const sources = computed<StreamSource[]>(() => {
  const threads: StreamSource[] = threadPosts.value.threads.map((t) => {
    const root = t.messages.find((m) => m.is_root) ?? null;
    return {
      threadId: t.thread_id,
      root,
      messages: t.messages.filter((m) => m !== root),
      unreadIds: t.unread_post_ids,
    };
  });
  const owned = new Set(threads.flatMap((t) => t.messages.map((m) => m.post_id)));

  const channel = channelPosts.data.value;
  const out = channel
    ? [
        {
          threadId: null,
          root: null,
          messages: channel.messages.filter((m) => !owned.has(m.post_id)),
          unreadIds: channel.unread_post_ids.filter((id) => !owned.has(id)),
        },
        ...threads,
      ]
    : threads;
  return out;
});

const stream = computed(() => buildStream(sources.value));
const items = computed(() => stream.value.flatMap((g) => g.items));
const messages = computed<ThreadMessage[]>(() => items.value.map((i) => i.msg));
const channelMessages = computed<ThreadMessage[]>(
  () => channelPosts.data.value?.messages ?? [],
);
/** Mattermost's own answer to "is there anything before this window". */
const canLoadEarlier = computed(
  () => window_.value.before < MAX_UNREAD_WINDOW && !!channelPosts.data.value?.has_earlier,
);
/** The window is full, so the channel may well go on past it: the endpoint
 *  fetches `limit_after` posts from the first unread one, and a channel with
 *  more unread than that loads its oldest and none of its newest. Nothing
 *  loaded can bound a write past the end of a window like that. */
const windowIsFull = computed(
  () => (channelPosts.data.value?.unread_post_ids.length ?? 0) >= window_.value.after,
);
const canLoadLater = computed(() => windowIsFull.value && window_.value.after < MAX_UNREAD_WINDOW);

function loadEarlier(): void {
  if (!canLoadEarlier.value || isFetching.value) return;
  window_.value = {
    ...window_.value,
    before: Math.min(window_.value.before + EARLIER_STEP, MAX_UNREAD_WINDOW),
  };
}

/** Unread messages are not opt-in: reaching the end of the loaded window asks
 *  for the next one. The read cursor is unaffected - it is bounded by what was
 *  in the viewport, and a message that only got rendered was never seen. */
function loadLater(): void {
  if (!canLoadLater.value || isFetching.value) return;
  window_.value = {
    ...window_.value,
    after: Math.min(window_.value.after + LATER_STEP, MAX_UNREAD_WINDOW),
  };
}

let endObserver: IntersectionObserver | null = null;

function observeEnd(el: Element | null): void {
  endObserver?.disconnect();
  endObserver = null;
  if (!el || typeof IntersectionObserver === 'undefined') return;
  endObserver = new IntersectionObserver((entries) => {
    if (entries.some((e) => e.isIntersecting)) loadLater();
  });
  endObserver.observe(el);
}

onScopeDispose(() => {
  endObserver?.disconnect();
  endObserver = null;
});

const { observe, seen } = useSeenMessages();

/** What each cursor may be moved to, per ledger. Never one bound for all of
 *  them: see lib/unreadStream.ts. */
const plan = computed(() => planCursors(sources.value, seen.value));
const unseenCount = computed(() => plan.value.unseenCount);

// Only once something has been seen: with nothing seen the button does nothing
// anyway, and the count would read as a warning about the click.
const doneLabel = computed(() =>
  plan.value.hasSeen && unseenCount.value > 0
    ? `Tot hier gelezen - ${unseenCount.value} ${unseenCount.value === 1 ? 'blijft' : 'blijven'} ongelezen`
    : 'Tot hier gelezen',
);

function threadWord(count: number): string {
  return `${count} ${count === 1 ? 'draadje' : 'draadjes'}`;
}

const markChannelRead = useMarkChannelRead();
const markChannelReadAll = useMarkChannelReadAll();
const markThreadRead = useMarkThreadRead();

/** The post the channel cursor sat in front of before a call - what undo
 *  restores. */
function channelPostAfter(cursorMs: number): string | null {
  return channelMessages.value.find((m) => Date.parse(m.posted_at) > cursorMs)?.post_id ?? null;
}

/** One cursor write, with the undo that puts it back. Written as a list so a
 *  partial failure can be reported per ledger instead of as one verdict. */
interface CursorWrite {
  /** 'channel' or the thread id: what the toast names when this one fails. */
  ledger: 'channel' | 'thread';
  run: () => Promise<(() => Promise<unknown>) | null>;
}

function channelBoundedWrite(postId: string): CursorWrite {
  return {
    ledger: 'channel',
    run: async () => {
      const response = await markChannelRead.mutateAsync({
        accountId: props.row.accountId,
        channelId: props.row.channel_id,
        postId,
      });
      const restore = channelPostAfter(response.previous_last_viewed_at);
      if (!restore) return null;
      return () =>
        markChannelRead.mutateAsync({
          accountId: props.row.accountId,
          channelId: props.row.channel_id,
          postId: restore,
        });
    },
  };
}

function channelUnboundedWrite(): CursorWrite {
  return {
    ledger: 'channel',
    run: async () => {
      const response = await markChannelReadAll.mutateAsync({
        accountId: props.row.accountId,
        channelId: props.row.channel_id,
      });
      const restore = channelPostAfter(response.previous_last_viewed_at);
      if (!restore) return null;
      return () =>
        markChannelRead.mutateAsync({
          accountId: props.row.accountId,
          channelId: props.row.channel_id,
          postId: restore,
        });
    },
  };
}

function threadWrite(threadId: string, timestamp: number): CursorWrite {
  return {
    ledger: 'thread',
    run: async () => {
      const response = await markThreadRead.mutateAsync({
        accountId: props.row.accountId,
        threadId,
        channelId: props.row.channel_id,
        timestamp,
      });
      return () =>
        markThreadRead.mutateAsync({
          accountId: props.row.accountId,
          threadId,
          channelId: props.row.channel_id,
          timestamp: response.previous_last_viewed_at,
        });
    },
  };
}

function subject(channel: boolean, threads: number, channelText: string): string {
  const parts: string[] = [];
  if (channel) parts.push(channelText);
  if (threads > 0) parts.push(threadWord(threads));
  return parts.join(' en ');
}

/** Several writes, one click: what succeeded is said, what failed is said too,
 *  and undo only offers back what really moved. */
async function runWrites(writes: CursorWrite[], tail: string, channelText: string): Promise<void> {
  if (!writes.length) return;
  const results = await Promise.allSettled(writes.map((w) => w.run()));

  const undos: (() => Promise<unknown>)[] = [];
  let okChannel = false;
  let okThreads = 0;
  let failChannel = false;
  let failThreads = 0;
  results.forEach((result, i) => {
    const isChannel = writes[i]!.ledger === 'channel';
    if (result.status === 'fulfilled') {
      if (isChannel) okChannel = true;
      else okThreads += 1;
      if (result.value) undos.push(result.value);
      return;
    }
    if (isChannel) failChannel = true;
    else failThreads += 1;
  });

  const failed = subject(failChannel, failThreads, 'het kanaal');
  if (!okChannel && !okThreads) {
    toastBus.add({ message: `Bijwerken van ${failed} is mislukt.`, durationMs: 6000 });
    return;
  }

  const ok = `${subject(okChannel, okThreads, channelText)} bijgewerkt.`;
  const message = failed ? `${ok} Bijwerken van ${failed} is mislukt.${tail}` : `${ok}${tail}`;
  if (!undos.length) {
    toastBus.add({ message, durationMs: 4000 });
    return;
  }
  showStatusToast({
    message,
    undo: () => {
      void Promise.allSettled(undos.map((u) => u())).then((back) => {
        if (back.some((r) => r.status === 'rejected')) {
          toastBus.add({ message: 'Niet alles kon worden teruggezet.', durationMs: 6000 });
        }
      });
    },
  });
}

/** The safe action. Every cursor bounded by what was seen in its own ledger,
 *  so an unseen message stays unread wherever it sat. */
async function markSeenRead(): Promise<void> {
  let current = plan.value;
  if (!current.hasSeen) return;

  let full = windowIsFull.value;
  if (!current.channelPostId && current.channelAllSeen) {
    // Everything loaded in the channel was seen, so there is no post to bound
    // the write with. Look again before giving up: a message that arrived since
    // is exactly what this action protects. Residual window: a message arriving
    // between this refetch and the write below is not covered.
    const result = await channelPosts.refetch();
    // refetch() resolves with a result and never throws: on a failure the stale
    // payload survives unchanged, which proves nothing about the channel.
    if (result.isError) full = true;
    else {
      current = plan.value;
      full = windowIsFull.value;
    }
  }

  const writes: CursorWrite[] = [];
  let channelText = 'Kanaal';
  /** The write stops at the end of the window, so the count cannot be given. */
  let stoppedAtWindowEnd = false;
  if (current.channelPostId) {
    writes.push(channelBoundedWrite(current.channelPostId));
  } else if (current.channelAllSeen && full && current.channelNewestSeenId) {
    // Everything loaded was seen, but the window stops before the channel does,
    // so there are unread messages nobody has laid eyes on. The newest loaded
    // message bounds the write instead: it goes back to being the first unread
    // one and everything behind it stays untouched.
    writes.push(channelBoundedWrite(current.channelNewestSeenId));
    stoppedAtWindowEnd = true;
  } else if (current.channelAllSeen) {
    // Nothing unseen left to name, and a post id cannot bound a cursor past the
    // last post. This is the re-verified everything-seen caller `read-all`
    // documents: unbounded, but only after the refetch above proved there is
    // nothing to swallow, and only on a window that reaches the channel's end.
    writes.push(channelUnboundedWrite());
    channelText = 'Kanaal tot en met het laatste bericht';
  }
  for (const t of current.threads) writes.push(threadWrite(t.threadId, t.timestampMs));

  // Nothing behind the window has been counted, so a number there would be a
  // promise the write does not keep.
  const left = current.unseenCount;
  const tail = stoppedAtWindowEnd
    ? ' De berichten na dit venster blijven ongelezen.'
    : left > 0
      ? ` ${left} ongelezen ${left === 1 ? 'bericht' : 'berichten'} blijven staan.`
      : '';

  await runWrites(writes, tail, channelText);
}

/** Whose promote menu is open. The action bar reveals on hover, and a menu
 *  whose trigger fades out from under the pointer is a trap. */
const menuOpenFor = ref<string | null>(null);

function onPromoteMenuToggle(postId: string, e: Event): void {
  const open = (e as ToggleEvent).newState === 'open';
  menuOpenFor.value = open ? postId : menuOpenFor.value === postId ? null : menuOpenFor.value;
}

function authorName(m: ThreadMessage): string {
  return m.author_display_name || m.author_username || 'onbekend';
}

// Author alone repeats across a run of messages from the same person; the
// timestamp is what actually tells two per-message controls apart in speech.
function actionSubject(m: ThreadMessage): string {
  return `${authorName(m)}, ${formatRelative(m.posted_at)}`;
}

/** Thread blocks whose replies before the first unread one are on screen.
 *  Keyed by group, and they are already in the payload: the thread endpoint
 *  answers with the whole thread, so this reveals rather than fetches. */
const openedEarlier = ref(new Set<string>());

/** The blocks by key, so revealing can hand focus to the one it grew. */
const groupRefs = new Map<string, HTMLElement>();

function registerGroup(key: string, el: Element | null): void {
  if (el) groupRefs.set(key, el as HTMLElement);
  else groupRefs.delete(key);
}

/** One way only: the replies are already read history, and hiding them again
 *  is not something the reader asked for. The control goes with them. */
async function revealEarlier(key: string): Promise<void> {
  openedEarlier.value = new Set(openedEarlier.value).add(key);
  // The button that had focus is gone now; the block it grew takes it over.
  await nextTick();
  groupRefs.get(key)?.focus();
}

function earlierLabel(group: StreamGroup): string {
  const count = group.earlier.length;
  return `Toon ${count} eerdere ${count === 1 ? 'antwoord' : 'antwoorden'}`;
}

/** The thread's own message and the earlier replies it revealed, in the order
 *  they are drawn. Never part of `items`: the replies are context, and so is a
 *  read root. */
function contextMessages(group: StreamGroup): ThreadMessage[] {
  if (!group.root) return [];
  return openedEarlier.value.has(group.key) ? [group.root, ...group.earlier] : [group.root];
}

/** Which thread a message belongs to, for the reply it opens. The root and the
 *  earlier replies belong to it too: answering the thread's own message is
 *  answering the thread. */
const threadOf = computed(() => {
  const map = new Map<string, string>();
  for (const group of stream.value) {
    if (!group.threadId) continue;
    for (const msg of [...(group.root ? [group.root] : []), ...group.earlier]) {
      map.set(msg.post_id, group.threadId);
    }
    for (const item of group.items) map.set(item.msg.post_id, group.threadId);
  }
  return map;
});

/** Everything on screen, context included: what the open composer answers is
 *  looked up here, and the thread's own message is not one of `items`. */
const replyableMessages = computed<ThreadMessage[]>(() =>
  stream.value.flatMap((g) => [...contextMessages(g), ...g.items.map((i) => i.msg)]),
);

/** The message being answered, if any. One composer at a time: a second open
 *  composer under a message further down reads as a second draft. */
const replyingTo = ref<string | null>(null);
// A function ref, not a string one: a template ref inside v-for collects into
// an array, and only one composer is ever open.
const replyComposerRef = ref<{ focus: () => void } | null>(null);

async function toggleReply(postId: string): Promise<void> {
  const opening = replyingTo.value !== postId;
  replyingTo.value = opening ? postId : null;
  if (!opening) {
    focusReplyTrigger(postId);
    return;
  }
  await nextTick();
  replyComposerRef.value?.focus();
}

/**
 * `r` on a keyboard-focused message, through the same seam a card uses. Only
 * openForReply is ours: the other shortcuts name card actions, and a message
 * is not a card, so they report "not applicable" and keep their key free.
 */
const focusedMessage = ref<string | null>(null);

const messageRunner: CardActionRunner = {
  run: () => false,
  openBubblePopover: () => false,
  switchTrack: () => false,
  openForReply: () => {
    const postId = focusedMessage.value;
    if (!postId) return false;
    void toggleReply(postId);
    return true;
  },
};

function onMessageFocusIn(e: FocusEvent): void {
  const el = e.target instanceof HTMLElement ? e.target : null;
  const message = el?.closest<HTMLElement>('[data-nav-id][data-post-id]');
  const postId = message?.getAttribute('data-nav-id') ?? null;
  focusedMessage.value = postId;
  if (postId) registerCardActionRunner(messageRunner);
  else unregisterCardActionRunner(messageRunner);
}

/** Focus leaving for something that is not another message hands `r` back:
 *  on a row it then opens nothing, which is what a row without a runner of
 *  its own already says. */
function onMessageFocusOut(e: FocusEvent): void {
  const next = e.relatedTarget;
  if (next instanceof HTMLElement && next.closest('[data-nav-id][data-post-id]')) return;
  focusedMessage.value = null;
  unregisterCardActionRunner(messageRunner);
}

onScopeDispose(() => unregisterCardActionRunner(messageRunner));

/** One action bar per message, so the composer can hand focus back to the
 *  button that opened it instead of dropping the user on <body>. */
const actionBars = new Map<string, { focusReply: () => void }>();

function registerBar(postId: string, instance: unknown): void {
  if (instance) actionBars.set(postId, instance as { focusReply: () => void });
  else actionBars.delete(postId);
}

function focusReplyTrigger(postId: string): void {
  actionBars.get(postId)?.focusReply();
}

/**
 * The second Escape. The editor's own first one moves focus to its toolbar
 * rather than closing anything - it would be a keyboard trap otherwise, and a
 * dialog's Escape used to take it from there. A Postvak composer sits in the
 * page with no dialog behind it, so that second press had nowhere to land.
 */
function onComposerEscape(e: KeyboardEvent, postId: string): void {
  // The key is checked here rather than with Vue's `.escape` modifier: only
  // `.esc` is an alias in this version, and `.escape` silently matched nothing.
  if (e.key !== 'Escape') return;
  if (isEditableTarget(e)) return;
  e.stopPropagation();
  closeReply(postId);
}

function closeReply(postId: string): void {
  replyingTo.value = null;
  focusReplyTrigger(postId);
}

/** Reacting writes to Mattermost and nowhere else: no card, no outgoing row.
 *  The action bar picks the emoji, the message's own ReactionBar owns the
 *  optimistic state, so both routes end up in one row. */
const reactionBars = new Map<string, { toggle: (emoji: string) => void }>();

const accounts = useAccounts();

/** The Mattermost link for one message, from the account's server and the
 *  channel's team. Null while the account list is still loading. */
function permalinkFor(postId: string): string | null {
  const account = accounts.data.value?.accounts.find((a) => a.id === props.row.accountId);
  return postPermalink(account?.base_url, props.row.team_name, postId);
}

/** Every message draws its reactions through MessageItem, which owns the bar;
 *  the floating action bar writes into that same one. */
function registerReactions(postId: string, instance: unknown): void {
  if (!instance) {
    reactionBars.delete(postId);
    return;
  }
  const item = instance as { toggleReaction: (emoji: string) => void };
  reactionBars.set(postId, { toggle: (emoji) => item.toggleReaction(emoji) });
}

function react(postId: string, emoji: string): void {
  reactionBars.get(postId)?.toggle(emoji);
}

/** A stream message, and only a stream message: its reaction bar plus the
 *  element seen-tracking watches. Context never passes through here - `observe`
 *  may only ever meet what `group.items` holds, or a root the block absorbed
 *  from the channel run. */
function registerStreamMessage(postId: string, instance: unknown): void {
  registerReactions(postId, instance);
  const el = (instance as { $el?: unknown } | null)?.$el;
  observe(el instanceof Element ? el : null, postId);
}

function registerContext(
  group: StreamGroup,
  index: number,
  postId: string,
  instance: unknown,
): void {
  if (index === 0 && group.rootUnread) registerStreamMessage(postId, instance);
  else registerReactions(postId, instance);
}

const reactionTarget = computed(() =>
  postvakReactionTarget(props.row.accountId, props.row.channel_id),
);
const currentUser = computed(
  () => channelPosts.data.value?.current_user ?? threadPosts.value.threads[0]?.current_user ?? null,
);

const { isOpen: lightboxOpen, currentImage, openImage, close: closeLightbox } = useImageLightbox();

/** What every message in the stream is drawn with, context and unread alike.
 *  The card renders the same component with the same shape; only the route a
 *  reaction takes differs, which is what `target` carries. */
const messageProps = computed(() => ({
  target: reactionTarget.value,
  accountId: props.row.accountId,
  mentions: {},
  currentUser: currentUser.value,
  // The stream around it dates every message relatively.
  relativeTime: true,
  // The floating action bar is the add-reaction control here, for every message
  // in the stream alike.
  hideAddReaction: true,
}));

/** What the open composer answers. The card composer's own target is built the
 *  same way; the composer cannot tell the two apart. */
const replyTarget = computed(() => {
  const m = replyableMessages.value.find((x) => x.post_id === replyingTo.value);
  if (!m) return null;
  return postReplyTarget({
    accountId: props.row.accountId,
    channelId: props.row.channel_id,
    postId: m.post_id,
    authorName: authorName(m),
    channelTarget: channelTargetFromPost({
      // The unread listing types this as a plain string; the values are the
      // same four Mattermost channel types.
      channel_type: props.row.channel_type as ChannelType,
      channel_display_name: props.row.display_name,
    }),
    threadId: threadOf.value.get(m.post_id) ?? null,
  });
});
</script>

<template>
  <div
    :class="$style.wrap"
    @focusin="onMessageFocusIn"
    @focusout="onMessageFocusOut"
  >
    <div
      v-if="isLoading"
      :class="$style.skeletonBody"
      aria-busy="true"
    >
      <span
        :class="[$style.skeletonBar, $style.skeletonLine]"
        data-testid="skeleton"
      />
      <span
        :class="[$style.skeletonBar, $style.skeletonLineShort]"
        data-testid="skeleton"
      />
    </div>

    <p
      v-else-if="isError"
      :class="$style.note"
    >
      Berichten laden is mislukt.
    </p>

    <p
      v-else-if="messages.length === 0"
      :class="$style.note"
    >
      Geen berichten om te tonen.
    </p>

    <template v-else>
      <p
        v-if="failedThreads > 0"
        :class="$style.note"
        role="alert"
      >
        {{ threadWord(failedThreads) }} kon niet worden geladen.
      </p>

      <EarlierButton
        v-if="canLoadEarlier"
        :label="isFetching ? 'Eerdere berichten laden...' : 'Toon eerdere berichten'"
        :busy="isFetching"
        data-testid="earlier-messages"
        @click="loadEarlier"
      />

      <ul
        :class="$style.list"
        :aria-label="`Ongelezen berichten in ${row.display_name}`"
      >
        <!-- One group per run of channel messages, and one per thread: a
             thread sits where its oldest unread reply does and is read whole,
             its own message first, in the shape a card gives it. -->
        <li
          v-for="group in stream"
          :key="group.key"
          :class="[$style.group, group.threadId ? $style.threadGroup : '']"
          :data-thread-id="group.threadId ?? undefined"
        >
          <!-- The block is named on a div, not on the list item: an <li> with
               a role of its own stops being one, and takes the list with it. -->
          <div
            v-if="group.root"
            :ref="(el) => registerGroup(group.key, el as Element | null)"
            role="group"
            tabindex="-1"
            :aria-label="`Draadje van ${authorName(group.root)}`"
          >
            <div
              :class="$style.context"
              data-testid="thread-root"
            >
              <ul :class="$style.list">
                <template
                  v-for="(ctx, i) in contextMessages(group)"
                  :key="ctx.post_id"
                >
                  <!-- The same message the replies below get: the thread's own
                       message is answered and reacted to like any other. -->
                  <MessageItem
                    :ref="(el) => registerContext(group, i, ctx.post_id, el)"
                    v-bind="messageProps"
                    :msg="ctx"
                    :indented="i > 0"
                    :unread="(i === 0 && group.rootUnread) || undefined"
                    :nav-id="i === 0 && group.rootUnread ? ctx.post_id : undefined"
                    @open-image="openImage"
                  >
                    <template #actions>
                      <MessageActionBar
                        :ref="(el) => registerBar(ctx.post_id, el)"
                        :subject="actionSubject(ctx)"
                        :active="replyingTo === ctx.post_id || menuOpenFor === ctx.post_id"
                        @react="react(ctx.post_id, $event)"
                        :reply-open="replyingTo === ctx.post_id"
                  @reply="toggleReply(ctx.post_id)"
                      >
                        <template #extra>
                          <nldd-icon-button
                            size="sm"
                            variant="neutral-transparent"
                            icon="ellipsis"
                            popup-type="menu"
                            :class="$style.ellipsisMenu"
                            :accessible-label="`Meer acties voor het bericht van ${actionSubject(ctx)}`"
                            data-testid="message-action-more"
                          >
                            <MessagePromoteMenu
                              slot="popup"
                              :account-id="row.accountId"
                              :channel-id="row.channel_id"
                              :post-id="ctx.post_id"
                              :permalink="permalinkFor(ctx.post_id)"
                              @toggle="onPromoteMenuToggle(ctx.post_id, $event)"
                            />
                          </nldd-icon-button>
                        </template>
                      </MessageActionBar>
                    </template>
                  </MessageItem>
                  <li
                    v-if="replyingTo === ctx.post_id && replyTarget"
                    data-composer-row="ctx"
                    @keydown="onComposerEscape($event, ctx.post_id)"
                  >
                    <ReplyComposer
                      :key="ctx.post_id"
                      :ref="(el) => (replyComposerRef = el as { focus: () => void } | null)"
                      :target="replyTarget!"
                      @sent="closeReply(ctx.post_id)"
                      @scheduled="closeReply(ctx.post_id)"
                    />
                  </li>
                </template>
              </ul>
            </div>

            <!-- The button goes with the replies: there is no collapsing back. -->
            <EarlierButton
              v-if="group.earlier.length > 0 && !openedEarlier.has(group.key)"
              :label="earlierLabel(group)"
              data-testid="earlier-replies"
              @click="revealEarlier(group.key)"
            />
          </div>

          <ul :class="[$style.list, group.threadId ? $style.threadReplies : '']">
            <template
              v-for="item in group.items"
              :key="item.msg.post_id"
            >
              <!-- The same component the context above it gets, and the one a
                   card draws: attachments, reactions and the lightbox with
                   it. Only this one is handed to seen-tracking. -->
              <MessageItem
                :ref="(el) => registerStreamMessage(item.msg.post_id, el)"
                v-bind="messageProps"
                :msg="item.msg"
                :unread="item.unread"
                :nav-id="item.msg.post_id"
                @open-image="openImage"
              >
                <template #actions>
                  <!-- Overlays the message's top-right corner, so revealing it
                       moves nothing. -->
                  <MessageActionBar
                    :ref="(el) => registerBar(item.msg.post_id, el)"
                    :subject="actionSubject(item.msg)"
                    :active="replyingTo === item.msg.post_id || menuOpenFor === item.msg.post_id"
                    :reply-open="replyingTo === item.msg.post_id"
                    @react="react(item.msg.post_id, $event)"
                    @reply="toggleReply(item.msg.post_id)"
                  >
                    <template #extra>
                      <nldd-icon-button
                        size="sm"
                        variant="neutral-transparent"
                        icon="ellipsis"
                        popup-type="menu"
                        :class="$style.ellipsisMenu"
                        :accessible-label="`Meer acties voor het bericht van ${actionSubject(item.msg)}`"
                        data-testid="message-action-more"
                      >
                        <MessagePromoteMenu
                          slot="popup"
                          :account-id="row.accountId"
                          :channel-id="row.channel_id"
                          :post-id="item.msg.post_id"
                          :permalink="permalinkFor(item.msg.post_id)"
                          @toggle="onPromoteMenuToggle(item.msg.post_id, $event)"
                        />
                      </nldd-icon-button>
                    </template>
                  </MessageActionBar>
                </template>
              </MessageItem>
              <li
                v-if="replyingTo === item.msg.post_id && replyTarget"
                data-composer-row="stream"
                @keydown="onComposerEscape($event, item.msg.post_id)"
              >
                <ReplyComposer
                  :key="item.msg.post_id"
                  :ref="(el) => (replyComposerRef = el as { focus: () => void } | null)"
                  :target="replyTarget!"
                  @sent="closeReply(item.msg.post_id)"
                  @scheduled="closeReply(item.msg.post_id)"
                />
              </li>
            </template>
          </ul>
        </li>
      </ul>

      <!-- No button: what is behind this is unread, so scrolling to it is the
           whole gesture. The read cursor still only covers what was seen. -->
      <div
        v-if="canLoadLater"
        :ref="(el) => observeEnd(el as Element | null)"
        :class="$style.autoLoad"
        data-testid="auto-load"
      >
        <nldd-activity-indicator
          v-if="isFetching"
          size="20"
          show-text
          text="Meer berichten laden..."
        />
      </div>

      <div :class="$style.actions">
        <Hint
          :active="!!doneHintActive"
          text="Tot hier gelezen"
          :supporting-text="`Dit verplaatst je leescursor in Mattermost naar het nieuwste bericht dat je echt hebt gezien - in het kanaal en in elk draadje apart.\nMattermost kent geen leesstatus per bericht, maar één cursor per kanaal en per draadje: alles waar je niet langs bent gescrold blijft ongelezen. Daarom heet de knop 'tot hier', niet 'gelezen'.`"
          placement="top"
          @close="emit('doneHintClose', $event)"
        >
          <!-- A navigation unit like the messages above it, so j/k reach the
               button that ends the row instead of stopping at the last
               message. On the button itself, not on a wrapper: focus has to
               land on something that can be pressed. -->
          <nldd-button
            size="sm"
            variant="secondary"
            start-icon="check-mark"
            :text="doneLabel"
            :disabled="!plan.hasSeen || undefined"
            :data-nav-id="`${row.accountId}-${row.channel_id}-done`"
            data-testid="done-here"
            @click="markSeenRead"
          />
        </Hint>
      </div>
    </template>

    <ImageLightbox
      v-if="lightboxOpen && currentImage"
      :src="currentImage.src"
      :alt="currentImage.alt"
      :on-close="closeLightbox"
    />
  </div>
</template>

<style module>
.wrap {
  display: flex;
  flex-direction: column;
  gap: var(--primitives-space-8);
}

.note {
  margin: 0;
  color: var(--semantics-content-secondary-color);
  font-style: italic;
}

.list {
  display: flex;
  flex-direction: column;
  gap: var(--primitives-space-4);
  margin: 0;
  padding: 0;
  list-style: none;
}

.group {
  list-style: none;
}

/* A thread reads as one unit, the way ChannelContextView draws a nested one:
   the whole block - its own message, the replies before the first unread one
   and the unread ones - sits on a tinted ground, so no rule down its side is
   needed to hold it together. */
.threadGroup {
  background: var(--semantics-surfaces-tinted-background-color);
  border-radius: var(--primitives-corner-radius-sm);
  padding: var(--primitives-space-8);
}

.context {
  margin-bottom: var(--primitives-space-4);
}

/* MessageItem paints its own base background, which would hide the block. */
.threadGroup li {
  background: transparent;
}

/* The replies sit under the thread's own message, matching MessageItem's own
   reply indent so the earlier replies and the unread ones share one left edge. */
.threadReplies {
  margin-left: var(--primitives-space-20);
}

/* MessageItem drops the reply indent below 640px; the unread replies follow it. */
@media (max-width: 640px) {
  .threadGroup .threadReplies {
    margin-left: 0;
  }
}

/* Always visible, never hover-only: the action has to be reachable by keyboard
   and show its focus ring. */
.actions {
  display: flex;
  align-items: center;
  gap: var(--primitives-space-8);
  padding-top: var(--primitives-space-4);
}

/* The end of the loaded window: room enough for the observer to meet it before
   the last message is off screen. */
.autoLoad {
  min-height: var(--primitives-space-40);
}

.skeletonBody {
  display: flex;
  flex-direction: column;
  gap: var(--primitives-space-8);
  margin: var(--primitives-space-4) 0;
}
.skeletonBar {
  display: inline-block;
  border-radius: var(--semantics-controls-xs-corner-radius);
  background: var(--semantics-dividers-color);
}
.skeletonLine { width: 100%; height: 0.8em; }
.skeletonLineShort { width: 60%; height: 0.8em; }

/* NLDD has no vertical-dots icon; the button is icon-only and square, so
   rotating the whole host reads as a vertical stack without touching its
   shadow DOM. */
.ellipsisMenu {
  transform: rotate(90deg);
}
</style>
