<!--
  The messages of one channel on its own page, oldest first: what a Postvak row
  draws, without the reading. Nothing here observes a message or moves a read
  cursor, so looking through a channel leaves it exactly as unread as it was.

  History is on request: "Toon eerdere berichten" at the top pages back, and
  the reader stays with the message they were at. A thread is one block under
  its own message, folded until asked for. Answering in one opens it, so the
  reply is not sent into a fold.
-->
<script setup lang="ts">
import { computed, nextTick, onMounted, ref, shallowRef, watch } from 'vue';

import { useQueryClient } from '@tanstack/vue-query';

import { unreadQk, useUnreadThreadPosts } from '../../api/unread';
import { useStreamMessages } from '../../composables/useStreamMessages';
import { useThreadChoices } from '../../composables/useThreadChoices';
import { refElement } from '../../lib/refElement';
import { holdPosition, pageScroller } from '../../lib/scrollport';
import { buildEntries, footerRootIds, shownReplies } from '../../lib/threadBlocks';
import { formatDateTime } from '../../lib/timeFormat';
import type { StreamGroup } from '../../lib/unreadStream';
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
}>();

const emit = defineEmits<{ loadEarlier: [] }>();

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

// A channel opens at its newest message, as a conversation is read.
onMounted(() => scrollToEnd());

// Measured before the new message is drawn: someone reading back stays put.
watch(
  () => [props.messages.at(-1)?.post_id, props.hasUnread] as const,
  async ([newest, hasUnread], [previous, hadUnread]) => {
    const isLonger = (newest && newest !== previous) || (hasUnread && !hadUnread);
    if (!isLonger || !nearEnd()) return;
    await nextTick();
    scrollToEnd();
  },
);

function loadEarlier(): void {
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

const { choices, followBusy, setOpen, toggleThread, setFollowing } = useThreadChoices({
  accountId: () => props.accountId,
  channelId: () => channelId.value,
  retry: () => openedPosts.value.refetch(),
});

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
  onAnswer: (rootId) => setOpen(rootId, true),
});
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
          v-bind="messageBindings(row.root)"
        />
        <MessageThread
          v-else
          :root="row.root"
          :block="row.block"
          :replies="row.block ? shownReplies(row.block, true) : []"
          :follow-busy="followBusy.has(row.id)"
          :message-bindings="messageBindings"
          :register-message="registerMessage"
          @toggle="toggleThread"
          @follow="setFollowing"
        />
      </template>
    </MessageList>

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
