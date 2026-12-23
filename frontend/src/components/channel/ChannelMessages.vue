<!--
  The messages of one channel on its own page, oldest first: what a Postvak row
  draws, without the reading. Nothing here observes a message or moves a read
  cursor, so looking through a channel leaves it exactly as unread as it was.

  History is on request: "Toon eerdere berichten" at the top pages back, and
  the reader stays with the message they were at. A thread is one block under
  its own message, folded until asked for. Answering in one opens it, so the
  reply is not sent into a fold.

  Opened at a message (`anchorId`), the list starts there instead of at the
  end, with that message framed, and "Toon latere berichten" at the bottom
  pages forward for as long as the channel goes on.
-->
<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue';

import { useQueryClient } from '@tanstack/vue-query';

import { unreadQk, useUnreadThreadPosts } from '../../api/unread';
import { useStreamMessages } from '../../composables/useStreamMessages';
import { useThreadChoices } from '../../composables/useThreadChoices';
import { refElement } from '../../lib/refElement';
import { holdPosition, pageScroller } from '../../lib/scrollport';
import { buildEntries, footerRootIds, shownReplies, type ThreadBlock } from '../../lib/threadBlocks';
import { formatDateTime } from '../../lib/timeFormat';
import type { StreamGroup, StreamItem } from '../../lib/unreadStream';
import type {
  ChannelHeader,
  Reactor,
  ThreadMessage,
  ThreadPostsResponse,
} from '../../types/api';
import MessageList from '../messages/MessageList.vue';
import MessageOverlays from '../messages/MessageOverlays.vue';
import MessageThread from '../messages/MessageThread.vue';
import EarlierButton from '../postvak/EarlierButton.vue';
import StreamMessage from '../postvak/StreamMessage.vue';

const props = defineProps<{
  accountId: string;
  channel: ChannelHeader;
  /** Oldest first. */
  messages: ThreadMessage[];
  /** Puts a button under the messages, which takes room. */
  hasUnread: boolean;
  collapsedThreads: boolean;
  currentUser: Reactor | null;
  hasEarlier: boolean;
  loadingEarlier: boolean;
  earlierFailed: boolean;
  /** The message the page was opened at, if any. */
  anchorId?: string | null;
  /** The channel message `anchorId` is drawn under: itself, or its thread's
   *  own message when it is a reply under collapsed threads. */
  anchorRootId?: string | null;
  /** The channel goes on after the newest message here. */
  hasLater?: boolean;
  loadingLater?: boolean;
  laterFailed?: boolean;
}>();

const emit = defineEmits<{ loadEarlier: []; loadLater: [] }>();

const channelId = computed(() => props.channel.channel_id);
const isConversation = computed(
  () => props.channel.channel_type === 'D' || props.channel.channel_type === 'G',
);

/** How far from the end still counts as reading the newest messages. */
const NEAR_END_PX = 160;
/** Web components in the messages upgrade and grow after the first paint. */
const SETTLE_FRAMES = 10;

const listRef = ref<HTMLElement | null>(null);
const endRef = ref<HTMLElement | null>(null);

function nearEnd(): boolean {
  const page = pageScroller(endRef.value);
  return page.scrollTop + page.clientHeight >= page.scrollHeight - NEAR_END_PX;
}

function scrollToEnd(framesLeft = SETTLE_FRAMES): void {
  endRef.value?.scrollIntoView({ block: 'end' });
  if (framesLeft > 0) requestAnimationFrame(() => scrollToEnd(framesLeft - 1));
}

/** The message the page was opened at, or the one it answers until its thread
 *  has loaded. */
function anchorElement(): Element | null {
  for (const id of [props.anchorId, props.anchorRootId]) {
    const el = id ? elementOf(id) : null;
    if (el) return el;
  }
  return null;
}

function scrollToAnchor(framesLeft = SETTLE_FRAMES): void {
  const el = anchorElement();
  // A message taller than the window is read from its start, not its middle.
  const tall = !!el && el.getBoundingClientRect().height > window.innerHeight;
  el?.scrollIntoView({ block: tall ? 'start' : 'center' });
  if (framesLeft > 0) requestAnimationFrame(() => scrollToAnchor(framesLeft - 1));
}

/** The reader left the place the page opened at. A scroll event cannot tell:
 *  the page scrolls itself too. */
let readerMoved = false;

/** Reading goes on from the message asked for: the link that led here is gone,
 *  and focus with it. Focus the reader has placed themselves stays there. */
function focusAnchor(framesLeft = SETTLE_FRAMES): void {
  if (readerMoved) return;
  if (document.activeElement && document.activeElement !== document.body) return;
  const el = props.anchorId ? elementOf(props.anchorId) : null;
  if (!(el instanceof HTMLElement)) return;
  el.tabIndex = -1;
  el.focus({ preventScroll: true });
  // A row in an nldd-box is not rendered until the box has drawn its slot,
  // and focus() does nothing on an element that is not rendered.
  if (document.activeElement !== el && framesLeft > 0) {
    requestAnimationFrame(() => focusAnchor(framesLeft - 1));
  }
}

const MOVING_KEYS = ['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ', 'Tab'];

function onReaderMove(e: Event): void {
  if (e instanceof KeyboardEvent && !MOVING_KEYS.includes(e.key)) return;
  readerMoved = true;
}

const MOVE_EVENTS = ['wheel', 'touchmove', 'keydown'] as const;
const MOVE_LISTENER = { capture: true, passive: true };

// A channel opens at its newest message, as a conversation is read. Opened at
// a message, it opens there.
onMounted(() => {
  if (!props.anchorId) {
    scrollToEnd();
    return;
  }
  scrollToAnchor();
  focusAnchor();
  for (const type of MOVE_EVENTS) window.addEventListener(type, onReaderMove, MOVE_LISTENER);
});
onUnmounted(() => {
  for (const type of MOVE_EVENTS) window.removeEventListener(type, onReaderMove, MOVE_LISTENER);
});

// Measured before the new message is drawn: someone reading back stays put.
// So does someone paging forward through history: a later page is not news.
watch(
  () => [props.messages.at(-1)?.post_id, props.hasUnread, props.hasLater] as const,
  async ([newest, hasUnread], [previous, hadUnread, wasWindow]) => {
    const isLonger = (newest && newest !== previous) || (hasUnread && !hadUnread);
    if (!isLonger || wasWindow || !nearEnd()) return;
    await nextTick();
    scrollToEnd();
  },
);

function loadEarlier(): void {
  readerMoved = true;
  if (!props.loadingEarlier) emit('loadEarlier');
}

// The page grows above the reader, who stays with what they were reading.
// Measured as the earlier page arrives and before it is drawn, not at the
// click: they may have scrolled on while it loaded.
watch(
  () => props.messages[0]?.post_id,
  (first, previous) => {
    if (!previous || first === previous) return;
    const hold = holdPosition(
      () => listRef.value?.querySelector(`[data-post-id="${previous}"]`) ?? null,
    );
    void nextTick(hold);
  },
);

const earlierRef = ref<unknown>(null);
const startRef = ref<HTMLElement | null>(null);

// The last earlier page takes the button away. Focus that sat on it moves to
// the line that replaces it instead of falling back to the page.
watch(
  () => props.hasEarlier,
  async (has) => {
    if (has || !refElement(earlierRef.value)?.contains(document.activeElement)) return;
    await nextTick();
    startRef.value?.focus({ preventScroll: true });
  },
);

function loadLater(): void {
  readerMoved = true;
  if (!props.loadingLater) emit('loadLater');
}

/** A message is no tab stop: it takes focus this once. */
function focusMessage(postId: string): void {
  const el = elementOf(postId);
  if (!(el instanceof HTMLElement)) return;
  el.tabIndex = -1;
  el.focus({ preventScroll: true });
}

const laterRef = ref<HTMLElement | null>(null);

// "Toon latere berichten" moves down or disappears, so focus goes on to the
// first message it brought.
watch(
  [() => props.messages.at(-1)?.post_id, () => props.hasLater],
  async (_now, [previous, wasWindow]) => {
    if (!wasWindow || !laterRef.value?.contains(document.activeElement)) return;
    const brought = props.messages.findIndex((m) => m.post_id === previous) + 1;
    const next = props.messages[brought] ?? props.messages.at(-1);
    await nextTick();
    if (next) focusMessage(next.post_id);
  },
);

const { choices, followBusy, setOpen, toggleThread, setFollowing } = useThreadChoices({
  accountId: () => props.accountId,
  channelId: () => channelId.value,
  retry: () => openedPosts.value.refetch(),
});

function onToggleThread(block: ThreadBlock): void {
  // Asking again for the thread of the reply is asking for the reply.
  if (block.failed && block.rootId === props.anchorRootId) readerMoved = false;
  toggleThread(block);
}

// Opened at a reply: under collapsed threads that is only drawn inside its
// thread, which therefore stands open.
watch(
  () => (props.anchorRootId !== props.anchorId ? props.anchorRootId : null),
  (root) => {
    if (root) setOpen(root, true);
  },
  { immediate: true },
);

/** Threads only stand apart under Collapsed Reply Threads. Without it the
 *  replies are channel messages like any other. */
const openIds = computed(() =>
  props.collapsedThreads
    ? props.messages.filter((m) => choices.value.toggledOpen.get(m.post_id)).map((m) => m.post_id)
    : [],
);
const openedPosts = useUnreadThreadPosts(() => props.accountId, channelId, openIds);

/** Every thread fetched in this visit, by root, folded again or not: the count
 *  on a message paged back to is a snapshot, and a thread answered in from
 *  here has to keep its footer once it is folded. */
const fetchedById = shallowRef<ReadonlyMap<string, ThreadPostsResponse>>(new Map());
watch(
  () => openedPosts.value.threads,
  (threads) => {
    if (threads.every((t) => fetchedById.value.get(t.thread_id) === t)) return;
    const next = new Map(fetchedById.value);
    for (const t of threads) next.set(t.thread_id, t);
    fetchedById.value = next;
  },
  { immediate: true },
);

const footerRoots = computed(() => {
  const roots = footerRootIds(
    { messages: props.messages, unread_post_ids: [], collapsed_threads: props.collapsedThreads },
    [],
  );
  for (const [id, thread] of fetchedById.value) {
    if (thread.messages.some((m) => m.post_id !== id)) roots.add(id);
  }
  return roots;
});

const queryClient = useQueryClient();

// The poll brings a root's new reply count and time, not the reply: an open
// thread fetches again when its root says there is more.
const openMarks = computed(() => {
  const open = new Set(openIds.value);
  return new Map(
    props.messages
      .filter((m) => open.has(m.post_id))
      .map((m) => [m.post_id, `${m.reply_count} ${m.last_reply_at ?? ''}`]),
  );
});
watch(openMarks, (now, before) => {
  for (const [id, mark] of now) {
    const was = before.get(id);
    if (was !== undefined && was !== mark) {
      void queryClient.invalidateQueries({ queryKey: unreadQk.threadPosts(props.accountId, id) });
    }
  }
});

const stream = computed<StreamGroup[]>(() =>
  props.messages.length === 0
    ? []
    : [
        {
          key: 'channel',
          threadId: null,
          root: null,
          earlier: [],
          // Never unread and never tracked: this page reads no cursor.
          items: props.messages.map((msg) => ({ msg, unread: false, tracked: false })),
        },
      ],
);

const entries = computed(() =>
  buildEntries(stream.value, footerRoots.value, openIds.value, choices.value, {
    byId: fetchedById.value,
    pendingIds: openedPosts.value.pendingIds,
    failedIds: openedPosts.value.failedIds,
  }),
);

/** One row per root, plain or thread. A message becomes a thread at its first
 *  reply, and a row that keeps its key and its shape is not mounted again for
 *  it: the composer under it stays, and so does focus. */
const rows = computed(() =>
  entries.value.map((entry) =>
    entry.kind === 'message'
      ? { id: entry.item.msg.post_id, root: entry.item, block: null }
      : { id: entry.block.rootId, root: entry.block.root, block: entry.block },
  ),
);

const {
  drawn,
  replyingTo,
  elementOf,
  messageBindings,
  registerMessage,
  bindMentions,
  mentionPopover,
  closeMentionPopover,
  lightbox,
} = useStreamMessages({
  accountId: () => props.accountId,
  channel: () => props.channel,
  currentUser: () => props.currentUser,
  entries: () => entries.value,
  isRevealed: () => true,
  // To the minute: read back far enough, a relative time is the same for a
  // whole month.
  formatTime: formatDateTime,
  // The reply lands in this thread, so it stands open for it.
  onAnswer: (rootId) => {
    readerMoved = true;
    setOpen(rootId, true);
  },
  // A message beside the thread comes with the newest page, which a window
  // does not draw.
  threadOnly: () => !!props.hasLater,
});

// A reply shows up once its thread has loaded, which is after the page opened.
// By then the reader may be somewhere else, and stays there.
watch(
  () => !!props.anchorId && drawn.value.some((m) => m.post_id === props.anchorId),
  async (isDrawn) => {
    if (!isDrawn || readerMoved) return;
    await nextTick();
    scrollToAnchor();
    focusAnchor();
  },
  { once: true },
);

/** Mattermost takes no post or reaction in an archived channel, nor in one it
 *  would not describe: the header has no name then. */
const readOnly = computed(() => props.channel.archived || !props.channel.display_name);

/** Without collapsed threads a reply shows up with the newest page, and a
 *  window into history does not draw that one. */
const cannotReply = computed(
  () => readOnly.value || (props.hasLater && !props.collapsedThreads),
);

// "Antwoord" is gone as well, so focus in the composer goes to the message.
watch(readOnly, async (now) => {
  const postId = replyingTo.value;
  if (!now || !postId) return;
  const hadFocus = listRef.value
    ?.querySelector('[data-composer-row]')
    ?.contains(document.activeElement);
  replyingTo.value = null;
  await nextTick();
  if (hadFocus) focusMessage(postId);
});

function bindingsOf(item: StreamItem) {
  const { msg } = item;
  return {
    ...messageBindings(item),
    // MessageItem frames the message a card saved and marks it current. The
    // message this page was opened at stands out the same way.
    item: msg.post_id === props.anchorId ? { ...item, msg: { ...msg, is_saved: true } } : item,
    hideReply: cannotReply.value,
    readOnly: readOnly.value,
  };
}
</script>

<template>
  <nldd-container gap="8">
    <p
      v-if="earlierFailed"
      :class="$style.note"
      role="alert"
    >
      Eerdere berichten laden is mislukt.
    </p>
    <EarlierButton
      v-if="hasEarlier"
      ref="earlierRef"
      :label="loadingEarlier ? 'Eerdere berichten laden...' : 'Toon eerdere berichten'"
      data-testid="earlier-messages"
      @click="loadEarlier"
    />
    <p
      v-else-if="messages.length > 0"
      ref="startRef"
      :class="$style.start"
      tabindex="-1"
      data-testid="channel-start"
    >
      {{ isConversation ? 'Hier begint het gesprek.' : 'Hier begint het kanaal.' }}
    </p>

    <nldd-inline-dialog
      v-if="messages.length === 0"
      text="Nog geen berichten"
      :supporting-text="
        isConversation
          ? 'In dit gesprek is nog niets geschreven.'
          : 'In dit kanaal is nog niets geschreven.'
      "
    />

    <MessageList
      v-else
      :ref="(el) => { listRef = refElement(el); bindMentions(el); }"
      :aria-label="`Berichten in ${channel.display_name}`"
    >
      <template
        v-for="row in rows"
        :key="row.id"
      >
        <!-- Without Collapsed Reply Threads no message ever becomes a block. -->
        <StreamMessage
          v-if="!collapsedThreads && row.root"
          :ref="(el) => registerMessage(row.root!, el)"
          v-bind="bindingsOf(row.root)"
        />
        <MessageThread
          v-else
          :root="row.root"
          :block="row.block"
          :replies="row.block ? shownReplies(row.block, true) : []"
          :follow-busy="followBusy.has(row.id)"
          :message-bindings="bindingsOf"
          :register-message="registerMessage"
          @toggle="onToggleThread"
          @follow="setFollowing"
        />
      </template>
    </MessageList>

    <p
      v-if="laterFailed"
      :class="$style.note"
      role="alert"
    >
      Latere berichten laden is mislukt.
    </p>
    <!-- No `loading`, for the reason EarlierButton gives: the label says it. -->
    <nldd-button
      v-if="hasLater"
      ref="laterRef"
      appearance="accent-transparent"
      width="full"
      start-icon="chevron-down-small"
      :text="loadingLater ? 'Latere berichten laden...' : 'Toon latere berichten'"
      data-testid="later-messages"
      @click="loadLater"
    />

    <nldd-container
      ref="endRef"
      padding-top="8"
      padding-bottom="16"
    >
      <slot name="end" />
    </nldd-container>

    <MessageOverlays
      :account-id="accountId"
      :mention-popover="mentionPopover"
      :lightbox="lightbox"
      @close-mention="closeMentionPopover"
    />
  </nldd-container>
</template>

<style module>
.note {
  margin: 0;
}

.start {
  margin: 0;
  color: var(--semantics-content-secondary-color);
  font-size: var(--primitives-font-size-80);
  text-align: center;
}
</style>
