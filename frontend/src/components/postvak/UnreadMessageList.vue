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

  "Draadje tot hier gelezen" at the end of an open thread block is the same
  write for that thread alone.

  There is no "mark everything read" control: every cursor this view moves is
  bounded by what was on screen.
-->
<script setup lang="ts">
import { computed, nextTick, onScopeDispose, ref, watch } from 'vue';
import { useRouter } from 'vue-router';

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
import { useSeenMessages } from '../../composables/useSeenMessages';
import { useStreamMessages } from '../../composables/useStreamMessages';
import { useThreadChoices } from '../../composables/useThreadChoices';
import {
  registerCardActionRunner,
  unregisterCardActionRunner,
  type CardActionRunner,
} from '../../lib/cardActionBridge';
import { ACTION_ICON } from '../../lib/cardIcons';
import { refElement } from '../../lib/refElement';
import { holdPosition } from '../../lib/scrollport';
import { formatRelative } from '../../lib/timeFormat';
import {
  buildEntries,
  firstNew,
  footerRootIds,
  hiddenEarlier,
  openFooterRoots,
  shownEarlier,
  shownReplies,
  type ThreadBlock,
} from '../../lib/threadBlocks';
import {
  buildStream,
  planCursors,
  type StreamSource,
} from '../../lib/unreadStream';
import type { ThreadMessage } from '../../types/api';
import { notificationBus } from '../notifications';
import Hint from '../hints/Hint.vue';
import MessageList from '../messages/MessageList.vue';
import MessageOverlays from '../messages/MessageOverlays.vue';
import MessageThread from '../messages/MessageThread.vue';
import EarlierButton from './EarlierButton.vue';
import StreamMessage from './StreamMessage.vue';

const props = defineProps<{
  row: PostvakRowData;
  /** First-run tour coach-mark on "Tot hier gelezen" - only ever set on the first row. */
  doneHintActive?: boolean;
}>();

const emit = defineEmits<{ doneHintClose: [reason: string] }>();

const EARLIER_STEP = 20;
const LATER_STEP = 30;
const window_ = ref({ ...DEFAULT_UNREAD_WINDOW });

/** Listed threads you stopped following in this visit. Mattermost drops them
 *  from the unread list on the next poll; the block stays until a reload. */
const keptThreads = ref(new Set<string>());
const threadIds = computed(() => [
  ...new Set([...props.row.threads.map((t) => t.id), ...keptThreads.value]),
]);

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
const router = useRouter();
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
  if (marking.value || readBusy.value.size > 0) return;
  const rowEl = (e.currentTarget as HTMLElement).closest<HTMLElement>('li[data-card-id]');
  const neighbour = rowEl?.nextElementSibling ?? rowEl?.previousElementSibling ?? null;
  const openConcept = hasOpenReply();
  marking.value = true;
  try {
    await markSeenRead();
  } finally {
    marking.value = false;
  }
  // The row took the composer with it; the concept is kept, but out of sight.
  if (openConcept && rowEl && !rowEl.isConnected) {
    notificationBus.add({
      message: 'Je antwoord is bewaard in Concepten.',
      actionLabel: 'Bekijken',
      onAction: () => void router.push({ name: 'drafts' }),
    });
  }
  // A row read to the end leaves the Postvak and drops focus on <body>.
  const active = document.activeElement;
  const lost = !active || active === document.body || !active.isConnected;
  if (rowEl && !rowEl.isConnected && lost && neighbour instanceof HTMLElement && neighbour.isConnected) {
    (getFocusableWithin(neighbour)[0] ?? neighbour).focus();
  }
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

const { choices, followBusy, toggleThread, setFollowing } = useThreadChoices({
  accountId: () => props.row.accountId,
  channelId: () => props.row.channel_id,
  retry: () => openedPosts.value.refetch(),
});

/** Threads whose earlier replies the reader asked for in full. */
const revealedEarlier = ref(new Set<string>());

const footerRoots = computed(() => footerRootIds(channelPosts.data.value, threadIds.value));
const openedThreads = computed(() =>
  openFooterRoots(channelPosts.data.value, footerRoots.value, choices.value),
);
const openedPosts = useUnreadThreadPosts(
  () => props.row.accountId,
  () => props.row.channel_id,
  openedThreads,
);

const entries = computed(() =>
  buildEntries(stream.value, footerRoots.value, openedThreads.value, choices.value, {
    byId: new Map(openedPosts.value.threads.map((t) => [t.thread_id, t])),
    pendingIds: openedPosts.value.pendingIds,
    failedIds: openedPosts.value.failedIds,
  }),
);

function isRevealed(block: ThreadBlock): boolean {
  return revealedEarlier.value.has(block.rootId);
}

function earlierLabel(block: ThreadBlock): string {
  const count = hiddenEarlier(block, isRevealed(block));
  return `Toon ${count} eerdere ${count === 1 ? 'antwoord' : 'antwoorden'}`;
}

/** The blocks by root, so revealing can hand focus to the one it grew. */
const blockRefs = new Map<string, InstanceType<typeof MessageThread>>();

function registerBlock(rootId: string, instance: unknown): void {
  if (instance) blockRefs.set(rootId, instance as InstanceType<typeof MessageThread>);
  else blockRefs.delete(rootId);
}

function blockBox(rootId: string): HTMLElement | null {
  return blockRefs.get(rootId)?.box() ?? null;
}

/** One way only: the replies are read history. The replies below stay where
 *  the reader is, and the line that had focus hands it to the block. */
async function revealEarlier(block: ThreadBlock): Promise<void> {
  const firstShown = shownEarlier(block, isRevealed(block))[0] ?? block.fresh[0];
  const restore = holdPosition(() => (firstShown ? elementOf(firstShown.msg.post_id) : null));
  revealedEarlier.value = new Set(revealedEarlier.value).add(block.rootId);
  await nextTick();
  restore();
  blockBox(block.rootId)?.focus({ preventScroll: true });
}

/** Threads being marked read on their own. "Tot hier gelezen" waits for
 *  them: it may name an older reply in the same thread, and a thread write
 *  that lands last moves the cursor back. */
const readBusy = ref(new Set<string>());

/** "Tot hier gelezen" for one thread: its own ledger, through the same plan. */
function threadPlan(rootId: string) {
  const source = sources.value.find((s) => s.threadId === rootId);
  return planCursors(source ? [source] : [], seen.value);
}

function threadDoneLabel(rootId: string): string {
  const { hasSeen, unseenCount } = threadPlan(rootId);
  return hasSeen && unseenCount > 0
    ? `Draadje tot hier gelezen - ${unseenCount} ${unseenCount === 1 ? 'blijft' : 'blijven'} ongelezen`
    : 'Draadje tot hier gelezen';
}

async function readThread(block: ThreadBlock): Promise<void> {
  const { rootId } = block;
  const write = threadPlan(rootId).threads[0];
  if (marking.value || readBusy.value.has(rootId) || !write) return;
  const blockLi = blockBox(rootId)?.closest<HTMLElement>('li[data-thread-id]') ?? null;
  const entries = [blockLi?.nextElementSibling, blockLi?.previousElementSibling];
  const rowEl = blockLi?.closest<HTMLElement>('li[data-card-id]') ?? null;
  const neighbour = rowEl?.nextElementSibling ?? rowEl?.previousElementSibling ?? null;
  readBusy.value = new Set(readBusy.value).add(rootId);
  try {
    await markThreadRead.mutateAsync({
      accountId: props.row.accountId,
      threadId: rootId,
      channelId: props.row.channel_id,
      timestamp: write.timestampMs,
    });
  } catch {
    notificationBus.add({ message: 'Bijwerken van het draadje is mislukt.' });
  } finally {
    const busy = new Set(readBusy.value);
    busy.delete(rootId);
    readBusy.value = busy;
  }
  // The block or the whole row may leave with the replies. Focus stays where the reader is: the block, else the entry
  // that took its place - the row's own header is a scroll away.
  await nextTick();
  const active = document.activeElement;
  if (active && active !== document.body && active.isConnected) return;
  const blockEl = blockBox(rootId);
  const entry = entries.find((el): el is HTMLElement => el instanceof HTMLElement && el.isConnected);
  if (blockEl?.isConnected) blockEl.focus();
  else if (entry) {
    const message = entry.matches('[data-nav-id]') ? entry : entry.querySelector<HTMLElement>('[data-nav-id]');
    (message ?? getFocusableWithin(entry)[0] ?? entry).focus();
  }
  else if (rowEl?.isConnected) (getFocusableWithin(rowEl)[0] ?? rowEl).focus();
  else if (neighbour instanceof HTMLElement && neighbour.isConnected) {
    (getFocusableWithin(neighbour)[0] ?? neighbour).focus();
  }
}

function onFollow(block: ThreadBlock, following: boolean): void {
  if (!following && props.row.threads.some((t) => t.id === block.rootId)) {
    keptThreads.value = new Set(keptThreads.value).add(block.rootId);
  }
  void setFollowing(block, following);
}

const {
  messageBindings,
  registerMessage,
  toggleReply,
  elementOf,
  hasOpenReply,
  bindMentions,
  mentionPopover,
  closeMentionPopover,
  lightbox,
} = useStreamMessages({
  accountId: () => props.row.accountId,
  channel: () => props.row,
  currentUser: () =>
    channelPosts.data.value?.current_user ?? threadPosts.value.threads[0]?.current_user ?? null,
  entries: () => entries.value,
  isRevealed,
  formatTime: formatRelative,
  observe,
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

      <MessageList
        :ref="(el) => { listRef = refElement(el); bindMentions(el); }"
        :aria-label="`Ongelezen berichten in ${row.display_name}`"
      >
        <!-- Channel messages in time order, and every thread as one block: a
             listed one where its oldest unread reply sits, a footer-only one
             under its own message. -->
        <template
          v-for="entry in entries"
          :key="entry.key"
        >
          <StreamMessage
            v-if="entry.kind === 'message'"
            :ref="(el) => registerMessage(entry.item, el)"
            v-bind="messageBindings(entry.item)"
          />
          <MessageThread
            v-else
            :ref="(el) => registerBlock(entry.block.rootId, el)"
            :root="entry.block.root"
            :block="entry.block"
            :replies="shownReplies(entry.block, isRevealed(entry.block))"
            :follow-busy="followBusy.has(entry.block.rootId)"
            :message-bindings="messageBindings"
            :register-message="registerMessage"
            @toggle="toggleThread"
            @follow="onFollow"
          >
            <template #before-replies>
              <li v-if="entry.block.open && hiddenEarlier(entry.block, isRevealed(entry.block)) > 0">
                <nldd-button
                  :class="$style.earlierLine"
                  size="xs"
                  appearance="accent-transparent"
                  :text="earlierLabel(entry.block)"
                  data-testid="earlier-replies"
                  @click="revealEarlier(entry.block)"
                />
              </li>
            </template>
            <template #before-reply="{ reply }">
              <li
                v-if="reply === firstNew(entry.block)"
                :class="$style.newDivider"
                data-testid="new-replies"
              >
                <nldd-divider text="Nieuw" />
              </li>
            </template>
            <template #after-replies>
              <li
                v-if="entry.block.open && entry.block.newCount > 0"
                :class="$style.threadDone"
              >
                <nldd-button
                  size="sm"
                  appearance="secondary"
                  :start-icon="ACTION_ICON.complete"
                  :text="threadDoneLabel(entry.block.rootId)"
                  :disabled="!threadPlan(entry.block.rootId).hasSeen || marking || undefined"
                  :loading="readBusy.has(entry.block.rootId) || undefined"
                  :data-nav-id="`${row.accountId}-${row.channel_id}-${entry.block.rootId}-done`"
                  data-testid="thread-done-here"
                  @click="readThread(entry.block)"
                />
              </li>
            </template>
          </MessageThread>
        </template>
      </MessageList>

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
            appearance="secondary"
            start-icon="check-mark"
            :text="doneLabel"
            :disabled="!(plan.hasSeen || channelCountOnly) || readBusy.size > 0 || undefined"
            :loading="marking || undefined"
            :data-nav-id="`${row.accountId}-${row.channel_id}-done`"
            data-testid="done-here"
            @click="onDone"
          />
        </Hint>
      </div>
    </template>

    <MessageOverlays
      :account-id="row.accountId"
      :mention-popover="mentionPopover"
      :lightbox="lightbox"
      @close-mention="closeMentionPopover"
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

/* In the place of the replies it stands for, in the footer's type and on its
   axis (less the button's own padding). */
.earlierLine {
  margin-left: calc(var(--primitives-space-12) + 32px + var(--primitives-space-12) - var(--primitives-space-4));
  border-radius: var(--semantics-controls-xs-corner-radius);
}
/* A transparent NLDD button has no hover fill of its own. */
.earlierLine:hover {
  background: var(--semantics-buttons-neutral-tinted-background-color);
}

/* Where the unread replies start, the line Mattermost draws too. */
.newDivider {
  margin-left: calc(var(--primitives-space-12) + 32px + var(--primitives-space-12));
  padding-right: var(--primitives-space-12);
}

/* Under the last reply, on the replies' text axis. */
.threadDone {
  margin-left: calc(var(--primitives-space-12) + 32px + var(--primitives-space-12));
  padding: var(--primitives-space-4) 0 var(--primitives-space-12);
}

/* The replies drop their indent below 640px, and "Nieuw" stays with the
   replies it marks. */
@media (max-width: 640px) {
  .newDivider,
  .threadDone {
    margin-left: var(--primitives-space-12);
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
