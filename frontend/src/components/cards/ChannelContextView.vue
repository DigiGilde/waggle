<!--
  The message list a card can open over its own message, in two readings:

  - `channel`: a window of messages around the saved post, the way a Mattermost
    channel reads. The card's own thread sits in the slot its root holds, folded
    down to what places the saved message; one row opens the rest. Loads about
    five more channel posts per click in either direction.
  - `thread`: that thread on its own, without the channel around it, and with
    nothing folded. It fetches the thread only; the channel window is never
    requested.

  Both auto-scroll to the saved message on first load, and both render the same
  rows through the same MessageItem list.
-->
<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, watch } from 'vue';
import { useQueryClient } from '@tanstack/vue-query';

import { qk, useChannelContext, useThread } from '../../api/hooks';
import { useImageLightbox } from '../../composables/useImageLightbox';
import { useMentionPopover } from '../../composables/useMentionPopover';
import { useMessageMentions } from '../../composables/useMessageMentions';
import type { MmScheme } from '../../lib/mmLinks';
import {
  nestThreadInChannel,
  threadTimeline,
  timelineRows,
  type NestableThread,
  type NestedTimeline,
} from '../../lib/nestedTimeline';
import { centerInScrollport, scrollParent } from '../../lib/scrollport';
import type { ThreadMessage } from '../../types/api';
import ImageLightbox from './ImageLightbox.vue';
import MentionProfilePopover from './MentionProfilePopover.vue';
import MessageItem from './MessageItem.vue';

const props = defineProps<{
  cardId: string;
  accountId: string | null;
  channelId?: string;
  permalink?: string | null;
  scheme?: MmScheme;
  /** Which reading to render. Fixed per instance: the modal mounts one view per panel. */
  mode?: 'channel' | 'thread';
  /** Whether the saved post has a thread at all; the card knows, the window does not. */
  hasThread?: boolean;
  /** Supplied for the tour's demo card, which has no channel to fetch. */
  demo?: { channel: ThreadMessage[]; thread: NestableThread };
}>();

const threadMode = computed(() => props.mode === 'thread');
// Both queries are switched on at mount and stay that way, so the decision is
// read once here rather than tracked.
const wantsThread = props.mode === 'thread' || Boolean(props.hasThread);

const enabled = ref(!props.demo && props.mode !== 'thread');
const {
  data,
  isLoading,
  isError,
  isPaused,
  hasPreviousPage,
  hasNextPage,
  isFetchingPreviousPage,
  isFetchingNextPage,
  fetchPreviousPage,
  fetchNextPage,
  refetch,
} = useChannelContext(props.cardId, enabled);

// The query never goes stale and is never invalidated, because replaying its
// page chain drops everything after a before-page. Closing the view is the one
// moment where dropping it costs nothing: reopening starts from a fresh
// single-page window.
//
// Only the instance that fetched the window may drop it. Swapping panels mounts
// the new one before it unmounts the old, so a thread panel that dropped this
// key would cancel the window the channel panel is already fetching.
const queryClient = useQueryClient();
onUnmounted(() => {
  if (enabled.value) queryClient.removeQueries({ queryKey: qk.context(props.cardId) });
});

const messages = computed<ThreadMessage[]>(() => {
  const byId = new Map<string, ThreadMessage>();
  for (const page of data.value?.pages ?? []) {
    for (const m of page.messages) byId.set(m.post_id, m);
  }
  return [...byId.values()].sort(
    (a, b) => Date.parse(a.posted_at) - Date.parse(b.posted_at),
  );
});
const currentUser = computed(() => data.value?.pages?.[0]?.current_user ?? null);

// The modal fetches this same query on open, so it is normally a cache hit.
const {
  data: threadData,
  isLoading: threadIsLoading,
  isError: threadIsError,
  isPaused: threadIsPaused,
  refetch: refetchThread,
} = useThread(() => props.cardId, () => wantsThread);
const thread = computed(() => (wantsThread ? (threadData.value ?? null) : null));
// In thread mode the thread is the whole panel, so its failure is the panel's.
const threadFailed = computed(() => !threadMode.value && wantsThread && threadIsError.value);
const waitingForThread = computed(
  () => wantsThread && !threadData.value && !threadIsError.value,
);
// Shut until asked: the window is there for the channel, and the thread is one
// click away in either panel.
const expanded = ref(false);
const timeline = computed<NestedTimeline>(() => {
  if (props.demo) return nestThreadInChannel(props.demo.channel, props.demo.thread, expanded.value);
  if (threadMode.value) return threadTimeline(thread.value);
  return nestThreadInChannel(messages.value, thread.value, expanded.value);
});
const rows = computed(() => timelineRows(timeline.value));

// Which query the panel lives or dies by; in thread mode the window is never fetched.
const busy = computed(() => (threadMode.value ? threadIsLoading.value : isLoading.value));
const errored = computed(() => (threadMode.value ? threadIsError.value : isError.value));
const offline = computed(() => (threadMode.value ? threadIsPaused.value : isPaused.value));

// A failed page fetch also flips isError, so only an empty list is a failure;
// with messages on screen the load-more button is the retry.
const failed = computed(() => !rows.value.length && errored.value);
// Offline the fetch is paused, not running, so isLoading is false too; without
// this an empty list would claim the channel has nothing around the post.
const paused = computed(() => !rows.value.length && !errored.value && offline.value);
const empty = computed(
  () => !rows.value.length && !errored.value && !busy.value && !offline.value,
);

const copy = computed(() =>
  threadMode.value
    ? {
        region: 'Thread-berichten',
        loading: 'Thread laden...',
        failed: 'Thread niet beschikbaar.',
        paused: 'Geen verbinding. De thread verschijnt zodra je weer online bent.',
        empty: 'Geen antwoorden gevonden.',
      }
    : {
        region: 'Berichten rond het bewaarde bericht',
        loading: 'Omliggende berichten laden...',
        failed: 'Omliggende berichten niet beschikbaar.',
        paused: 'Geen verbinding. De omliggende berichten verschijnen zodra je weer online bent.',
        empty: 'Geen omliggende berichten gevonden.',
      },
);

function retry(): void {
  if (threadMode.value) refetchThread();
  else refetch();
}

const { isOpen, currentImage, openImage, close } = useImageLightbox();

const mentions = useMessageMentions({
  cardId: () => props.cardId,
  channelId: () => props.channelId ?? null,
  texts: () => rows.value.map((r) => r.msg.message),
  permalink: () => props.permalink ?? null,
  scheme: () => props.scheme ?? 'https',
});
const {
  popover: mentionPopover,
  bind: bindMentions,
  close: closeMentionPopover,
} = useMentionPopover(() => mentions.value);

// What every row is handed, so the three lists that render one cannot drift.
const itemProps = computed(() => ({
  cardId: props.cardId,
  accountId: props.accountId,
  mentions: mentions.value,
  currentUser: currentUser.value,
}));

const scrollRef = ref<HTMLElement | null>(null);
const earlierRef = ref<HTMLButtonElement | null>(null);
const laterRef = ref<HTMLButtonElement | null>(null);
const live = ref('');
let hasScrolled = false;

// immediate: the query can already be resolved when this watcher registers, and
// a change-only watch would then never fire. The latch waits for the thread as
// well: nesting it inserts rows above the anchor and moves it off centre.
watch(
  [data, threadData, threadIsError],
  async () => {
    if (hasScrolled) return;
    await nextTick();
    const anchor = scrollRef.value?.querySelector<HTMLElement>('li[data-saved="true"]');
    if (anchor) {
      centerInScrollport(anchor);
      hasScrolled = !waitingForThread.value;
    }
  },
  { immediate: true },
);

function endText(dir: 'earlier' | 'later'): string {
  if (dir === 'earlier' && !hasPreviousPage.value) return 'Begin van het kanaal bereikt.';
  if (dir === 'later' && !hasNextPage.value) return 'Einde van het kanaal bereikt.';
  return '';
}

function loadedText(added: number, dir: 'earlier' | 'later'): string {
  const noun = added === 1 ? 'bericht' : 'berichten';
  const adj = dir === 'earlier' ? 'eerder' : 'later';
  const label = added === 1 ? adj : `${adj}e`;
  const end = endText(dir);
  const tail = end ? ` ${end}` : '';
  // The count of what is on screen also keeps the text different every time,
  // so a repeated load is announced again instead of being a no-op mutation.
  return `${added} ${label} ${noun} geladen, ${rows.value.length} in beeld.${tail}`;
}

// Prepending above the reading position pushes it down; give back exactly the
// height that was inserted. Measured on the saved message rather than the first
// row: an earlier page can carry the root the thread nests under, which moves
// the whole group up the timeline.
async function loadEarlier(): Promise<void> {
  if (isFetchingPreviousPage.value) return;
  const hadFocus = document.activeElement === earlierRef.value;
  const hold =
    scrollRef.value?.querySelector('li[data-saved="true"]') ?? scrollRef.value?.querySelector('li');
  const scroller = scrollParent(scrollRef.value);
  const top = hold?.getBoundingClientRect().top ?? 0;
  const before = messages.value.length;
  await fetchPreviousPage();
  await nextTick();
  if (hold && scroller) scroller.scrollTop += hold.getBoundingClientRect().top - top;
  afterLoad(before, 'earlier', hadFocus, earlierRef.value);
}

async function loadLater(): Promise<void> {
  if (isFetchingNextPage.value) return;
  const hadFocus = document.activeElement === laterRef.value;
  const before = messages.value.length;
  await fetchNextPage();
  await nextTick();
  afterLoad(before, 'later', hadFocus, laterRef.value);
}

// The button unmounts when its direction runs out; without this the browser
// moves focus to <body>, outside the modal's tab order.
function afterLoad(
  before: number,
  dir: 'earlier' | 'later',
  hadFocus: boolean,
  button: HTMLElement | null,
): void {
  const added = messages.value.length - before;
  // has_more is one page optimistic: the last click can add nothing, and it is
  // the one that takes the button away.
  live.value = added > 0 ? loadedText(added, dir) : endText(dir);
  // preventScroll: the surrounding code exists to hold the reading position,
  // so the focus restore must not move it. Measured at 0px today only because
  // the group is taller than the scrollport.
  if (hadFocus && (!button || !button.isConnected)) {
    scrollRef.value?.focus({ preventScroll: true });
  }
}
</script>

<template>
  <div>
    <!-- Spinner is decorative; the text stays in role=status for the announcement. -->
    <div
      v-if="busy && !rows.length"
      :class="$style.status"
      role="status"
    >
      <nldd-activity-indicator
        size="20"
        aria-hidden="true"
      />
      {{ copy.loading }}
    </div>

    <!-- Error. The banner derives role="alert" from its variant; setting one
         here would override it. -->
    <nldd-banner
      v-else-if="failed"
      variant="critical"
      :text="copy.failed"
    >
      <nldd-button
        slot="actions"
        variant="secondary"
        text="Opnieuw proberen"
        @click="retry"
      />
    </nldd-banner>

    <!-- Offline: the fetch is paused, so this is not a loading state. -->
    <div
      v-else-if="paused"
      :class="$style.status"
      role="status"
    >
      {{ copy.paused }}
    </div>

    <!-- Empty but successful: no messages to show. -->
    <div
      v-else-if="empty"
      :class="$style.status"
      role="status"
    >
      {{ copy.empty }}
    </div>

    <!-- The messages themselves -->
    <template v-else>
      <div
        :ref="(el) => { bindMentions(el); scrollRef = el as HTMLElement | null; }"
        :class="$style.scroll"
        role="group"
        :aria-label="copy.region"
        tabindex="-1"
      >
        <div
          role="status"
          aria-live="polite"
          class="visually-hidden"
        >
          {{ live }}
        </div>

        <!-- Window chrome, kept out of thread mode: a disabled query keeps
             serving the pages the cache still holds, flags and all. -->
        <p
          v-if="!threadMode && isError"
          :class="$style.loadError"
          role="alert"
        >
          Meer berichten laden is mislukt.
        </p>

        <p
          v-if="threadFailed"
          :class="$style.loadError"
          role="alert"
        >
          De antwoorden op dit bericht konden niet worden geladen.
        </p>

        <button
          v-if="!threadMode && hasPreviousPage"
          ref="earlierRef"
          type="button"
          :class="$style.moreBtn"
          :aria-busy="isFetchingPreviousPage"
          @click="loadEarlier"
        >
          <nldd-icon
            name="chevron-up-small"
            size="16"
            aria-hidden="true"
          />
          {{ isFetchingPreviousPage ? 'Laden...' : 'Toon eerdere berichten' }}
        </button>

        <ol
          :class="$style.list"
          role="list"
        >
          <MessageItem
            v-for="row in timeline.before"
            :key="row.msg.post_id"
            v-bind="itemProps"
            :msg="row.msg"
            :indented="row.indented"
            @open-image="openImage"
          />

          <!-- The thread as one element: the rule down its side is drawn on this
               row, and the row that folds its replies away belongs inside it. -->
          <li
            v-if="timeline.group"
            :class="$style.group"
          >
            <ol
              :class="$style.list"
              role="list"
            >
              <MessageItem
                v-for="row in timeline.group.rows"
                :key="row.msg.post_id"
                v-bind="itemProps"
                :msg="row.msg"
                :indented="row.indented"
                @open-image="openImage"
              />

              <li v-if="timeline.group.collapse">
                <button
                  type="button"
                  :class="$style.collapseBtn"
                  :aria-expanded="expanded"
                  @click="expanded = !expanded"
                >
                  <!-- Direction of the action, like the load-more buttons: the
                       label is a verb, so a disclosure caret would contradict it. -->
                  <nldd-icon
                    :name="expanded ? 'chevron-up-small' : 'chevron-down-small'"
                    size="16"
                    aria-hidden="true"
                  />
                  {{ timeline.group.collapse }}
                </button>
              </li>
            </ol>
          </li>

          <MessageItem
            v-for="row in timeline.after"
            :key="row.msg.post_id"
            v-bind="itemProps"
            :msg="row.msg"
            :indented="row.indented"
            @open-image="openImage"
          />
        </ol>

        <button
          v-if="!threadMode && hasNextPage"
          ref="laterRef"
          type="button"
          :class="$style.moreBtn"
          :aria-busy="isFetchingNextPage"
          @click="loadLater"
        >
          <nldd-icon
            name="chevron-down-small"
            size="16"
            aria-hidden="true"
          />
          {{ isFetchingNextPage ? 'Laden...' : 'Toon latere berichten' }}
        </button>
      </div>

      <!-- Lightbox -->
      <ImageLightbox
        v-if="isOpen && currentImage"
        :src="currentImage.src"
        :alt="currentImage.alt"
        :on-close="close"
      />
    </template>

    <MentionProfilePopover
      v-if="mentionPopover"
      :user="mentionPopover.user"
      :account-id="accountId"
      :anchor="mentionPopover.anchor"
      @close="closeMentionPopover"
    />
  </div>
</template>

<style module>
.scroll {
  border: 1px solid var(--semantics-dividers-color);
  border-radius: var(--primitives-corner-radius-sm);
  background: var(--semantics-surfaces-base-background-color);
  padding: var(--primitives-space-12);
}

/* Also the group's own list: the rows inside a thread space like the rows
   around it. */
.list {
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: var(--primitives-space-12);
}

/* One rule for the whole thread, root included: the group is a real element, so
   the line is a single border rather than a bar per row. It sits in the panel's
   own padding, left of every message box - on a box border it would read as the
   saved message's marker. */
.group {
  border-left: 2px solid var(--semantics-dividers-color);
  padding-left: var(--primitives-space-6);
  margin-left: calc(-1 * var(--primitives-space-8));
}

/* Between the root and the replies it stands for, as its own row. */
.collapseBtn {
  display: inline-flex;
  align-items: center;
  gap: var(--primitives-space-4);
  margin-left: var(--primitives-space-12);
  padding: var(--primitives-space-4) var(--primitives-space-8);
  border-radius: var(--primitives-corner-radius-xs);
  color: var(--semantics-links-color);
  cursor: pointer;
}
.collapseBtn:hover {
  background: var(--semantics-buttons-neutral-tinted-background-color);
}

/* MessageItem drops the reply indent below 640px; the collapse row follows it. */
@media (max-width: 640px) {
  .collapseBtn {
    margin-left: 0;
  }
}

.moreBtn {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--primitives-space-4);
  width: 100%;
  padding: var(--primitives-space-8);
  border-radius: var(--primitives-corner-radius-xs);
  color: var(--semantics-links-color);
  cursor: pointer;
}
.moreBtn:hover {
  background: var(--semantics-buttons-neutral-tinted-background-color);
}
.moreBtn[aria-busy='true'] {
  color: var(--semantics-content-secondary-color);
  cursor: default;
}

.loadError {
  margin: 0 0 var(--primitives-space-8);
  color: var(--semantics-content-secondary-color);
  font-size: var(--primitives-font-size-80);
}

.status {
  display: flex;
  align-items: center;
  gap: var(--primitives-space-8);
  padding: var(--primitives-space-12);
  color: var(--semantics-content-secondary-color);
  font-size: var(--primitives-font-size-80);
}
</style>
