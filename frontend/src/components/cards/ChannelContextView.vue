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

import { qk, useChannelContext, usePostThreads, useThread } from '../../api/hooks';
import { useImageLightbox } from '../../composables/useImageLightbox';
import { useMessageMentions } from '../../composables/useMessageMentions';
import type { MmScheme } from '../../lib/mmLinks';
import {
  isThreadGroup,
  nestThreadInChannel,
  threadTimeline,
  timelineRows,
  type NestableThread,
  type NestedTimeline,
  type TimelineGroup,
} from '../../lib/nestedTimeline';
import { centerInScrollport, scrollParent } from '../../lib/scrollport';
import type { ThreadMessage } from '../../types/api';
import { cardReactionTarget } from '../composer/reactionTarget';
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

const emit = defineEmits<{
  /** Whether the panel draws the saved message itself. Until it does, the
   *  caller must keep its own copy: a window that is loading, empty or failed
   *  leaves the reader with nothing. */
  showsSavedMessage: [boolean];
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
  if (!enabled.value) return;
  queryClient.removeQueries({ queryKey: qk.context(props.cardId) });
  queryClient.removeQueries({ queryKey: qk.postThreads(props.cardId) });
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
// Shut until asked, per root: the window is there for the channel, and a
// thread is one click away.
const expandedIds = ref<ReadonlySet<string>>(new Set());
// The demo card has no thread query, so its own root can only come from the
// demo data; without it the tour would fetch the demo root as a foreign thread.
const ownRootId = computed(
  () => (props.demo?.thread.root_post_id ?? thread.value?.root_post_id) ?? null,
);
// The card's own thread comes from its own query; only the others are fetched here.
const openedForeign = computed(() =>
  [...expandedIds.value].filter((id) => id !== ownRootId.value),
);
const opened = usePostThreads(() => props.cardId, () => openedForeign.value);

// The modal keeps this instance while j/k steps to the next card.
watch(
  () => props.cardId,
  (_id, previous) => {
    expandedIds.value = new Set();
    if (enabled.value) queryClient.removeQueries({ queryKey: qk.postThreads(previous) });
  },
);

const timeline = computed<NestedTimeline>(() => {
  const options = { expanded: expandedIds.value, threads: opened.value.threads };
  if (props.demo) return nestThreadInChannel(props.demo.channel, props.demo.thread, options);
  if (threadMode.value) return threadTimeline(thread.value);
  return nestThreadInChannel(messages.value, thread.value, options);
});
const rows = computed(() => timelineRows(timeline.value));

// The saved post is one of the rows, framed - so only once there are rows.
watch(
  () => rows.value.some((row) => row.msg.is_saved),
  (shows) => emit('showsSavedMessage', shows),
  { immediate: true },
);
onUnmounted(() => emit('showsSavedMessage', false));

// A retry counts too: the query keeps its error while it refetches, so without
// this the row would read "Opnieuw proberen" for the whole backoff.
function isPending(group: TimelineGroup): boolean {
  if (group.own || !group.expanded) return false;
  return opened.value.pending.has(group.rootId) || opened.value.refetching.has(group.rootId);
}

function hasFailed(group: TimelineGroup): boolean {
  return !group.own && group.expanded && opened.value.failed.has(group.rootId);
}

// No return annotation: the literal union is what the nldd-icon prop accepts.
function foldIcon(group: TimelineGroup) {
  if (hasFailed(group)) return 'arrow-clockwise' as const;
  return group.expanded ? ('chevron-up-small' as const) : ('chevron-down-small' as const);
}

function foldLabel(group: TimelineGroup): string {
  if (isPending(group)) return 'Antwoorden laden...';
  if (hasFailed(group)) return 'Opnieuw proberen';
  return group.collapse ?? '';
}

// A failed thread keeps its row open as the retry; collapsing it would make
// recovering a two-click affair.
function onFold(group: TimelineGroup): void {
  if (hasFailed(group)) {
    queryClient.refetchQueries({ queryKey: qk.postThread(props.cardId, group.rootId) });
    return;
  }
  const next = new Set(expandedIds.value);
  if (!next.delete(group.rootId)) next.add(group.rootId);
  expandedIds.value = next;
}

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
        loading: 'Berichten laden...',
        failed: 'Eerdere en latere berichten niet beschikbaar.',
        paused: 'Geen verbinding. De berichten verschijnen zodra je weer online bent.',
        empty: 'Geen eerdere of latere berichten gevonden.',
      },
);

function retry(): void {
  if (threadMode.value) refetchThread();
  else refetch();
}

const { isOpen, currentImage, position, openImages, next, prev, close } = useImageLightbox();

const {
  mentions,
  popover: mentionPopover,
  bind: bindMentions,
  close: closeMentionPopover,
} = useMessageMentions({
  accountId: () => props.accountId,
  channelId: () => props.channelId ?? null,
  texts: () => rows.value.map((r) => r.msg.message),
  permalink: () => props.permalink ?? null,
  scheme: () => props.scheme ?? 'https',
});

// What every row is handed, so the three lists that render one cannot drift.
const itemProps = computed(() => ({
  target: cardReactionTarget(props.cardId),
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
    <!-- The component is its own live region and lays the label out itself; it
         fills the space the message list will take. -->
    <nldd-activity-indicator
      v-if="busy && !rows.length"
      size="20"
      show-text
      :text="copy.loading"
      :class="$style.loader"
    />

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
          {{ isFetchingPreviousPage ? 'Eerdere berichten laden...' : 'Toon eerdere berichten' }}
        </button>

        <ol
          :class="$style.list"
          role="list"
        >
          <template
            v-for="group in timeline"
            :key="group.rootId"
          >
            <MessageItem
              v-if="!isThreadGroup(group)"
              v-bind="itemProps"
              :msg="group.rows[0].msg"
              :indented="false"
              @open-images="openImages"
            />

            <!-- The thread as one element: the tinted block is drawn on this
                 row, and the row that folds its replies away belongs inside
                 it. -->
            <li
              v-else
              :class="$style.group"
            >
              <ol
                :class="$style.list"
                role="list"
              >
                <MessageItem
                  v-for="row in group.rows"
                  :key="row.msg.post_id"
                  v-bind="itemProps"
                  :msg="row.msg"
                  :indented="row.indented"
                  @open-images="openImages"
                />

                <li v-if="hasFailed(group)">
                  <p
                    :class="$style.loadError"
                    role="alert"
                  >
                    De antwoorden op dit bericht konden niet worden geladen.
                  </p>
                </li>

                <li v-if="group.collapse">
                  <button
                    type="button"
                    :class="$style.collapseBtn"
                    :aria-expanded="hasFailed(group) ? undefined : group.expanded"
                    :aria-busy="isPending(group)"
                    @click="onFold(group)"
                  >
                    <!-- Direction of the action, like the load-more buttons: the
                         label is a verb, so a disclosure caret would contradict it.
                         A failed row retries instead of folding, so it points
                         nowhere. -->
                    <nldd-icon
                      :name="foldIcon(group)"
                      size="16"
                      aria-hidden="true"
                    />
                    {{ foldLabel(group) }}
                  </button>
                </li>
              </ol>
            </li>
          </template>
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
          {{ isFetchingNextPage ? 'Latere berichten laden...' : 'Toon latere berichten' }}
        </button>
      </div>

      <!-- Lightbox -->
      <ImageLightbox
        v-if="isOpen && currentImage"
        :src="currentImage.src"
        :alt="currentImage.alt"
        :position="position ?? undefined"
        :on-prev="prev"
        :on-next="next"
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

/* The whole thread, root included, on one tinted ground: the group is a real
   element, so the block is a single surface rather than a bar per row, and the
   replies' own indent carries the hierarchy without a rule down its side. */
.group {
  background: var(--semantics-surfaces-tinted-background-color);
  border-radius: var(--primitives-corner-radius-sm);
  padding: var(--primitives-space-8);
}

/* MessageItem paints its own base background, which would hide the block. The
   saved message keeps its ring, which is what marks it on a tinted ground. */
.group li {
  background: transparent;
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

/* The indicator holds its circle back 1000ms so a quick load does not flash.
   Its host collapses to 0 until then, so without this the panel jumps twice:
   once on the click, once when the delay passes. Measured at 42px in place -
   the 20px circle, the component's own 4px gap and one 18px label line. */
.loader {
  /* NLDD's private token; nlddTokens.test.ts fails if a bump stops using it,
     because a stale override silently does nothing. Content tier, like the
     messages this stands in for. */
  --_text-font: var(--primitives-font-body-md-regular-snug);

  /* The indicator's host collapses to 0 during its 1000ms anti-flash delay, so
     without a reserved box the panel jumps twice. 51px measured in place, and
     it follows the font above: a bigger label makes a taller box. */
  min-height: 51px;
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
