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
import { computed, nextTick, onScopeDispose, ref, watch } from 'vue';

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
import { getFocusableWithin } from '../../composables/useCardKeyboardNav';
import { useImageLightbox } from '../../composables/useImageLightbox';
import { useMessageMentions } from '../../composables/useMessageMentions';
import { useSeenMessages } from '../../composables/useSeenMessages';
import { useAccounts, useSettings } from '../../api/hooks';
import { channelTargetFromPost } from '../../lib/channelLabel';
import {
  registerCardActionRunner,
  unregisterCardActionRunner,
  type CardActionRunner,
} from '../../lib/cardActionBridge';
import { mmSchemeFor, postPermalink } from '../../lib/mmLinks';
import { holdPosition } from '../../lib/scrollport';
import { formatRelative } from '../../lib/timeFormat';
import {
  buildStream,
  planCursors,
  type StreamGroup,
  type StreamItem,
  type StreamSource,
} from '../../lib/unreadStream';
import type { ChannelType, ThreadMessage } from '../../types/api';
import { notificationBus } from '../notifications';
import ImageLightbox from '../cards/ImageLightbox.vue';
import MentionProfilePopover from '../cards/MentionProfilePopover.vue';
import Hint from '../hints/Hint.vue';
import EarlierButton from './EarlierButton.vue';
import StreamMessage from './StreamMessage.vue';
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
/** A wider window is a new query that shows the old one meanwhile. A refetch of
 *  the same window, after "Tot hier gelezen" or in the background, loads
 *  nothing more and says nothing. */
const isLoadingMore = computed(() => isFetching.value && channelPosts.isPlaceholderData.value);
/** Busy until the refetch has landed: the row changing is the confirmation. */
const marking = ref(false);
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

/** The stream element the earlier page lands above. */
const listRef = ref<HTMLElement | null>(null);
let earlierHold: (() => void) | null = null;

/** The page grows above the reader, who stays with what they were reading.
 *  Held by post id: the group around the first message is keyed on it, so it
 *  is re-created once an earlier message joins its run. */
function loadEarlier(): void {
  if (!canLoadEarlier.value || isFetching.value || marking.value) return;
  const firstId = listRef.value?.querySelector<HTMLElement>('[data-post-id]')?.dataset.postId;
  earlierHold = firstId
    ? holdPosition(() => listRef.value?.querySelector(`[data-post-id="${firstId}"]`) ?? null)
    : null;
  window_.value = {
    ...window_.value,
    before: Math.min(window_.value.before + EARLIER_STEP, MAX_UNREAD_WINDOW),
  };
}

/** Unread messages are not opt-in: reaching the end of the loaded window asks
 *  for the next one. The read cursor is unaffected - it is bounded by what was
 *  in the viewport, and a message that only got rendered was never seen. */
function loadLater(): void {
  if (!canLoadLater.value || isFetching.value || marking.value) return;
  window_.value = {
    ...window_.value,
    after: Math.min(window_.value.after + LATER_STEP, MAX_UNREAD_WINDOW),
  };
}

// Threads named by the earlier page load after it, and land above the reader too.
const earlierSettled = computed(() => !isFetching.value && !threadPosts.value.isLoading);
watch([stream, earlierSettled], () => {
  earlierHold?.();
  if (earlierSettled.value) earlierHold = null;
}, { flush: 'post' });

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

/** Mattermost counts unread messages the window does not hold: a deleted post
 *  keeps `total_msg_count` up until the channel is viewed. Nothing is left to
 *  see, so the button must not wait for it. */
const channelCountOnly = computed(() => {
  const channel = channelPosts.data.value;
  return !!channel && channel.unread_count > 0 && channel.unread_post_ids.length === 0;
});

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

/** One cursor write. Written as a list so a partial failure can be reported
 *  per ledger instead of as one verdict. */
interface CursorWrite {
  /** What the notification names when this one fails. */
  ledger: 'channel' | 'thread';
  run: () => Promise<unknown>;
}

function channelBoundedWrite(postId: string): CursorWrite {
  return {
    ledger: 'channel',
    run: () =>
      markChannelRead.mutateAsync({
        accountId: props.row.accountId,
        channelId: props.row.channel_id,
        postId,
      }),
  };
}

function channelUnboundedWrite(): CursorWrite {
  return {
    ledger: 'channel',
    run: () =>
      markChannelReadAll.mutateAsync({
        accountId: props.row.accountId,
        channelId: props.row.channel_id,
      }),
  };
}

function threadWrite(threadId: string, timestamp: number): CursorWrite {
  return {
    ledger: 'thread',
    run: () =>
      markThreadRead.mutateAsync({
        accountId: props.row.accountId,
        threadId,
        channelId: props.row.channel_id,
        timestamp,
      }),
  };
}

/** Several writes, one click. Success needs no notification: the row itself shows
 *  what moved. A failure is said, per ledger. There is deliberately no undo. */
async function runWrites(writes: CursorWrite[]): Promise<void> {
  const results = await Promise.allSettled(writes.map((w) => w.run()));
  let failChannel = false;
  let failThreads = 0;
  results.forEach((result, i) => {
    if (result.status === 'fulfilled') return;
    if (writes[i]!.ledger === 'channel') failChannel = true;
    else failThreads += 1;
  });
  if (!failChannel && !failThreads) return;

  const parts: string[] = [];
  if (failChannel) parts.push('het kanaal');
  if (failThreads > 0) parts.push(threadWord(failThreads));
  notificationBus.add({ message: `Bijwerken van ${parts.join(' en ')} is mislukt.` });
}

/** The safe action. Every cursor bounded by what was seen in its own ledger,
 *  so an unseen message stays unread wherever it sat. */
async function markSeenRead(): Promise<void> {
  let current = plan.value;
  if (!current.hasSeen && !channelCountOnly.value) return;

  let full = windowIsFull.value;
  let countOnly = false;
  if (channelCountOnly.value || (!current.channelPostId && current.channelAllSeen)) {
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
      countOnly = channelCountOnly.value;
    }
  }

  const writes: CursorWrite[] = [];
  if (current.channelPostId) {
    writes.push(channelBoundedWrite(current.channelPostId));
  } else if (current.channelAllSeen && full && current.channelNewestSeenId) {
    // Everything loaded was seen, but the window stops before the channel does,
    // so there are unread messages nobody has laid eyes on. The newest loaded
    // message bounds the write instead: it goes back to being the first unread
    // one and everything behind it stays untouched.
    writes.push(channelBoundedWrite(current.channelNewestSeenId));
  } else if (current.channelAllSeen) {
    // Nothing unseen left to name, and a post id cannot bound a cursor past the
    // last post. This is the re-verified everything-seen caller `read-all`
    // documents: unbounded, but only after the refetch above proved there is
    // nothing to swallow, and only on a window that reaches the channel's end.
    writes.push(channelUnboundedWrite());
  } else if (countOnly) {
    // Same re-verification, with no unread post in the window at all.
    writes.push(channelUnboundedWrite());
  }
  for (const t of current.threads) writes.push(threadWrite(t.threadId, t.timestampMs));

  await runWrites(writes);
}

async function onDone(e: Event): Promise<void> {
  if (marking.value) return;
  const rowEl = (e.currentTarget as HTMLElement).closest<HTMLElement>('li[data-card-id]');
  const neighbour = rowEl?.nextElementSibling ?? rowEl?.previousElementSibling ?? null;
  marking.value = true;
  try {
    await markSeenRead();
  } finally {
    marking.value = false;
  }
  // A row read to the end leaves the Postvak and drops focus on <body>.
  const active = document.activeElement;
  const lost = !active || active === document.body || !active.isConnected;
  if (rowEl && !rowEl.isConnected && lost && neighbour instanceof HTMLElement && neighbour.isConnected) {
    (getFocusableWithin(neighbour)[0] ?? neighbour).focus();
  }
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
  // The replies open above the unread ones, which stay where the reader is.
  const restore = holdPosition(() => groupRefs.get(key)?.nextElementSibling ?? null);
  openedEarlier.value = new Set(openedEarlier.value).add(key);
  await nextTick();
  restore();
  // The button that had focus is gone now; the block it grew takes it over.
  groupRefs.get(key)?.focus({ preventScroll: true });
}

function earlierLabel(group: StreamGroup): string {
  const count = group.earlier.length;
  return `Toon ${count} eerdere ${count === 1 ? 'antwoord' : 'antwoorden'}`;
}

/** The thread's own message and the earlier replies it revealed, in the order
 *  they are drawn above the block's items. */
function contextItems(group: StreamGroup): StreamItem[] {
  if (!group.root) return [];
  return openedEarlier.value.has(group.key) ? [group.root, ...group.earlier] : [group.root];
}

/** Everything a group draws, in order. */
function shownItems(group: StreamGroup): StreamItem[] {
  return [...contextItems(group), ...group.items];
}

/** Which thread a message belongs to, for the reply it opens. The root and the
 *  earlier replies belong to it too: answering the thread's own message is
 *  answering the thread. */
const threadOf = computed(() => {
  const map = new Map<string, string>();
  for (const group of stream.value) {
    if (!group.threadId) continue;
    for (const item of shownItems(group)) map.set(item.msg.post_id, group.threadId);
  }
  return map;
});

/** What the open composer answers is looked up here. */
const replyableMessages = computed<ThreadMessage[]>(() =>
  stream.value.flatMap((g) => shownItems(g).map((i) => i.msg)),
);

/** The message being answered, if any. One composer at a time: a second open
 *  composer under a message further down reads as a second draft. */
const replyingTo = ref<string | null>(null);
async function toggleReply(postId: string): Promise<void> {
  const opening = replyingTo.value !== postId;
  replyingTo.value = opening ? postId : null;
  if (!opening) {
    focusReplyTrigger(postId);
    return;
  }
  await nextTick();
  messageRefs.get(postId)?.focusComposer();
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

/** Every drawn message by post id: the composer hands focus back to the
 *  button that opened it instead of dropping the user on <body>. */
const messageRefs = new Map<string, InstanceType<typeof StreamMessage>>();

/** Only a tracked item's element reaches seen-tracking: `observe` may never
 *  meet context. */
function registerMessage(item: StreamItem, instance: unknown): void {
  const postId = item.msg.post_id;
  const handle = instance as InstanceType<typeof StreamMessage> | null;
  if (handle) messageRefs.set(postId, handle);
  else messageRefs.delete(postId);
  if (item.tracked) observe(handle?.element() ?? null, postId);
}

function focusReplyTrigger(postId: string): void {
  messageRefs.get(postId)?.focusReply();
}

function closeReply(postId: string): void {
  replyingTo.value = null;
  focusReplyTrigger(postId);
}

const accounts = useAccounts();

/** The Mattermost link for one message, from the account's server and the
 *  channel's team. Null while the account list is still loading. */
function permalinkFor(postId: string): string | null {
  const account = accounts.data.value?.accounts.find((a) => a.id === props.row.accountId);
  return postPermalink(account?.base_url, props.row.team_name, postId);
}

const currentUser = computed(
  () => channelPosts.data.value?.current_user ?? threadPosts.value.threads[0]?.current_user ?? null,
);

const { isOpen: lightboxOpen, currentImage, openImage, close: closeLightbox } = useImageLightbox();

const settings = useSettings();
const {
  mentions,
  popover: mentionPopover,
  bind: bindMentions,
  close: closeMentionPopover,
} = useMessageMentions({
  accountId: () => props.row.accountId,
  channelId: () => props.row.channel_id,
  // Every loaded message, not only the stream: a thread's own message and its
  // earlier replies render as context.
  texts: () => sources.value.flatMap((s) => [s.root?.message, ...s.messages.map((m) => m.message)]),
  // Any message of the row will do: a profile link needs only server and team.
  permalink: () => (messages.value[0] ? permalinkFor(messages.value[0].post_id) : null),
  scheme: () => mmSchemeFor(settings.data.value?.open_links_in_desktop_app ?? false),
});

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
        :label="isLoadingMore ? 'Eerdere berichten laden...' : 'Toon eerdere berichten'"
        :disabled="marking"
        data-testid="earlier-messages"
        @click="loadEarlier"
      />

      <ul
        :ref="(el) => { listRef = el as HTMLElement | null; bindMentions(el); }"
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
            :aria-label="`Draadje van ${authorName(group.root.msg)}`"
          >
            <div
              :class="$style.context"
              data-testid="thread-root"
            >
              <ul :class="$style.list">
                <StreamMessage
                  v-for="(ctx, i) in contextItems(group)"
                  :key="ctx.msg.post_id"
                  :ref="(el) => registerMessage(ctx, el)"
                  :item="ctx"
                  :indented="i > 0"
                  :account-id="row.accountId"
                  :channel-id="row.channel_id"
                  :mentions="mentions"
                  :current-user="currentUser"
                  :permalink="permalinkFor(ctx.msg.post_id)"
                  :subject="actionSubject(ctx.msg)"
                  :reply-target="replyingTo === ctx.msg.post_id ? replyTarget : null"
                  @reply="toggleReply(ctx.msg.post_id)"
                  @close-reply="closeReply(ctx.msg.post_id)"
                  @open-image="openImage"
                />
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
            <StreamMessage
              v-for="item in group.items"
              :key="item.msg.post_id"
              :ref="(el) => registerMessage(item, el)"
              :item="item"
              :account-id="row.accountId"
              :channel-id="row.channel_id"
              :mentions="mentions"
              :current-user="currentUser"
              :permalink="permalinkFor(item.msg.post_id)"
              :subject="actionSubject(item.msg)"
              :reply-target="replyingTo === item.msg.post_id ? replyTarget : null"
              @reply="toggleReply(item.msg.post_id)"
              @close-reply="closeReply(item.msg.post_id)"
              @open-image="openImage"
            />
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
          v-if="isLoadingMore"
          size="20"
          show-text
          text="Meer berichten laden..."
        />
      </div>

      <div :class="$style.actions">
        <Hint
          :active="!!doneHintActive"
          text="Tot hier gelezen"
          :supporting-text="`Zet de berichten waar je langs bent gescrold in Mattermost op gelezen.\nWat je nog niet hebt gezien, blijft ongelezen.`"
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
            :disabled="!(plan.hasSeen || channelCountOnly) || undefined"
            :loading="marking || undefined"
            :data-nav-id="`${row.accountId}-${row.channel_id}-done`"
            data-testid="done-here"
            @click="onDone"
          />
        </Hint>
      </div>
    </template>

    <MentionProfilePopover
      v-if="mentionPopover"
      :user="mentionPopover.user"
      :account-id="row.accountId"
      :anchor="mentionPopover.anchor"
      @close="closeMentionPopover"
    />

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
</style>
