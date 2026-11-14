<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';

import type { Card } from '../../types/api';
import type { CardContentLookup } from '../../api/cardContent';
import type { CardActionKeySpec } from '../../lib/cardActionBridge';
import {
  matchQuickAction, quickActionShortcut, registerCardActionRunner, unregisterCardActionRunner,
} from '../../lib/cardActionBridge';
import { cardBodyPlaceholder } from '../../lib/cardBodyPlaceholder';
import { requestReplyFocus } from '../../stores/replyFocus';
import { STAGE_ICON } from '../../lib/cardIcons';
import {
  useCancelCleanup, useMarkViewed, usePatchCard, useRetryCleanup, useSettings,
} from '../../api/hooks';
import { refElement } from '../../lib/refElement';
import { shortcutFor } from '../../lib/shortcuts';
import { showStatusNotification } from '../../lib/statusNotification';
import { useAccountBadge } from '../../composables/useAccountBadge';
import { focusAdjacentCard } from '../../composables/useCardKeyboardNav';
import { useImageLightbox } from '../../composables/useImageLightbox';
import { useMessageMentions } from '../../composables/useMessageMentions';
import { useMmSourceMeta } from '../../composables/useMmSourceMeta';
import { mmAvatarUrl, mmSchemeFor } from '../../lib/mmLinks';
import { formatRelative, formatUntil } from '../../lib/timeFormat';
import AttachmentPreview from '../attachments/AttachmentPreview.vue';
import BubbleMenuButton from './BubbleMenuButton.vue';
import CardShell from './CardShell.vue';
import MmSourceBreadcrumb from './MmSourceBreadcrumb.vue';
import OwnContentBlock from '../overzicht/OwnContentBlock.vue';
import ImageLightbox from './ImageLightbox.vue';
import MentionProfilePopover from './MentionProfilePopover.vue';
import { initials } from './cardViewUtils';
import type { CardRowConfig, CardRowActionCtx, CardRowBuckets, CardRowQuickAction } from './cardListConfig';
import Hint from '../hints/Hint.vue';
import { isOnboardingCard } from '../../lib/onboardingCard';
import SafeMarkdown from '../SafeMarkdown.vue';

const DAY_MS = 24 * 60 * 60 * 1000;

const props = defineProps<{
  card: Card;
  config: CardRowConfig;
  /** Live message payload for the page's cards; required, because a row that
   *  never gets one renders as a placeholder forever. */
  content: CardContentLookup;
  onOpen: () => void;
  subKind?: 'main' | 'bubble';
  isDragging?: boolean;
  posInSet?: number;
  setSize?: number;
  actionsHintActive?: boolean;
  rowHintActive?: boolean;
  /** The section heading already says every card in it is done or read. */
  hideStateTag?: boolean;
  /** Filtered out by a search but kept mounted (display: none). */
  hidden?: boolean;
}>();

const emit = defineEmits<{
  actionsHintClose: [reason: string];
  rowHintClose: [reason: string];
}>();

const markViewed = useMarkViewed();
const patch = usePatchCard();
const cancelCleanup = useCancelCleanup();
const retryCleanup = useRetryCleanup();
const settings = useSettings();
const {
  isOpen: lightboxOpen,
  currentImage,
  position: lightboxPosition,
  openImages,
  next: lightboxNext,
  prev: lightboxPrev,
  close: closeLightbox,
} = useImageLightbox();

const scheme = computed(() => mmSchemeFor(settings.data.value?.open_links_in_desktop_app ?? false));
const meta = useMmSourceMeta(() => props.card, () => scheme.value, () => props.content);
const sd = computed(() => meta.value.sd);
const cardContent = computed(() => meta.value.content);
const bodyPlaceholder = computed(() => cardBodyPlaceholder(props.content));
const message = computed(() => cardContent.value?.message ?? '');

// Resolved, not loading: a tombstone, a failure and an offline pause all keep
// their labels and their actions - only a message still on its way gets bars.
const contentLoading = computed(
  () => !cardContent.value
    && !meta.value.isMissing
    && !props.content.isError
    && !props.content.isPaused,
);
const {
  mentions,
  popover: mentionPopover,
  bind: bindMentions,
  close: closeMentionPopover,
} = useMessageMentions({
  accountId: () => props.card.account_id,
  channelId: () => sd.value.channel_id,
  texts: () => [message.value],
  permalink: () => sd.value.permalink,
  scheme: () => scheme.value,
});
const serverBadge = useAccountBadge(() => props.card);

// ---------------------------------------------------------------------------
// Lifecycle-state buckets (drive status pills + quick-actions)
// ---------------------------------------------------------------------------

const isBubbleFuture = computed(() =>
  !!(props.card.bubble_up_at && new Date(props.card.bubble_up_at).getTime() > Date.now()),
);
const isCompleted = computed(() => props.card.completed_at !== null);
const isNew = computed(() =>
  !isCompleted.value
  && !isBubbleFuture.value
  && props.card.started_at === null
  && props.card.viewed_at === null,
);
const isDoeNu = computed(() =>
  !isCompleted.value
  && !isBubbleFuture.value
  && props.card.started_at !== null,
);
const isBacklog = computed(() =>
  !isCompleted.value
  && !isBubbleFuture.value
  && props.card.started_at === null
  && props.card.viewed_at !== null,
);
const isBubbled = computed(() => props.card.is_bubbled);
const isRead = computed(() => props.card.completed_at !== null);

const buckets = computed((): CardRowBuckets => ({
  isCompleted: isCompleted.value,
  isBubbleFuture: isBubbleFuture.value,
  isBubbled: isBubbled.value,
  isNew: isNew.value,
  isDoeNu: isDoeNu.value,
  isBacklog: isBacklog.value,
  isRead: isRead.value,
}));

// ---------------------------------------------------------------------------
// Todo-only status pills
// ---------------------------------------------------------------------------

const showBubbledUpPill = computed(() => {
  if (props.config.statusPills !== 'todo' || contentLoading.value) return false;
  if (!props.card.bubble_up_at) return false;
  const bubbledAt = new Date(props.card.bubble_up_at).getTime();
  if (bubbledAt > Date.now()) return false;
  const within24h = Date.now() - bubbledAt < DAY_MS;
  const viewedMs = props.card.viewed_at ? new Date(props.card.viewed_at).getTime() : 0;
  const notViewedSinceBubble = viewedMs < bubbledAt;
  return within24h && notViewedSinceBubble;
});

const cleanupFailed = computed(() =>
  props.config.statusPills === 'todo' && props.card.cleanup_status === 'failed',
);

// ---------------------------------------------------------------------------
// Action context builder
// ---------------------------------------------------------------------------

function buildCtx(): CardRowActionCtx {
  return {
    card: props.card,
    patch: {
      mutate: (args) => patch.mutate(args),
      isPending: patch.isPending,
    },
    markViewed: {
      mutate: (id) => markViewed.mutate(id),
      isPending: markViewed.isPending,
    },
    cancelCleanup: {
      mutateAsync: (id) => cancelCleanup.mutateAsync(id),
    },
    buckets: buckets.value,
  };
}

// ---------------------------------------------------------------------------
// Keyboard action bridge (cardActionBridge.ts): while this row holds focus
// it is the one card a letter shortcut like `v` can act on.
// ---------------------------------------------------------------------------

interface CardActionSnapshot {
  started_at: string | null;
  completed_at: string | null;
  bubble_up_at: string | null;
  viewed_at: string | null;
}

// Every status change gets a 5s undo notification (statusNotification.ts) so 'z' always has
// something to undo. 'complete' and unread-to-read 'toggle-read' already
// schedule one via cleanupNotification (cardListConfig.ts); a second here would
// overwrite it - there is only one status-notification slot. `before` snapshots the
// fields BEFORE `action.run()` mutates them, so undo restores exact values.
function showCardActionNotification(actionKey: string, wasRead: boolean, before: CardActionSnapshot): void {
  const id = props.card.id;
  const restore = (fields: Partial<CardActionSnapshot>) => patch.mutate({ id, ...fields });
  switch (actionKey) {
    case 'complete':
      return;
    case 'toggle-read':
      if (!wasRead) return; // unread -> read: cleanupNotification already showed one
      showStatusNotification({ message: 'Naar nog te lezen', undo: () => restore({ completed_at: before.completed_at }) });
      return;
    case 'to-doe-nu':
      showStatusNotification({
        message: 'Naar doe nu',
        undo: () => restore({
          started_at: before.started_at,
          completed_at: before.completed_at,
          bubble_up_at: before.bubble_up_at,
        }),
      });
      return;
    case 'pop-bubble':
      showStatusNotification({ message: 'Naar nog te lezen', undo: () => restore({ bubble_up_at: before.bubble_up_at }) });
      return;
    case 'to-backlog-new':
      // mark-viewed has no reverse endpoint, but the patch endpoint's
      // viewed_at is tri-state: an explicit null resets the card to Nieuw
      // (see CardPatch in the backend schema).
      showStatusNotification({ message: 'Naar backlog', undo: () => restore({ viewed_at: before.viewed_at }) });
      return;
    case 'to-backlog-other':
      showStatusNotification({
        message: 'Naar backlog',
        undo: () => restore({
          started_at: before.started_at,
          completed_at: before.completed_at,
          bubble_up_at: before.bubble_up_at,
        }),
      });
      return;
  }
}

function runCardAction(actionKeys: readonly CardActionKeySpec[]): boolean {
  // The demo card's actions are `inert` in the template (see isDemo below);
  // match that here so a shortcut can't do what a click can't.
  if (isDemo.value) return false;
  const ctx = buildCtx();
  const action = matchQuickAction(props.config.quickActions, actionKeys, (a) => a.show(ctx), ctx.buckets);
  if (!action || action.disabled(ctx)) return false;
  const before: CardActionSnapshot = {
    started_at: props.card.started_at,
    completed_at: props.card.completed_at,
    bubble_up_at: props.card.bubble_up_at,
    viewed_at: props.card.viewed_at,
  };
  const wasRead = ctx.buckets.isRead;
  action.run(ctx);
  showCardActionNotification(action.key, wasRead, before);
  // The action usually moves this card out of the section it's in.
  focusAdjacentCard(props.card.id);
  return true;
}

function quickActionHint(action: CardRowQuickAction): string {
  const ctx = buildCtx();
  const id = quickActionShortcut(action, props.config.quickActions, (a) => a.show(ctx), ctx.buckets);
  return id ? shortcutFor(id) : '';
}

// 'b': opens the same popover the card's own "Bubble up..." button opens.
// BubbleMenuButton.open() never touches focus, and TimePresetPicker's
// useFocusTrap snapshots document.activeElement on mount - the row, since
// this runs from its keydown handler - so Escape returns focus to the row,
// not to the never-focused trigger button.
const bubbleMenuRef = ref<InstanceType<typeof BubbleMenuButton> | null>(null);

function openBubblePopover(): boolean {
  if (isDemo.value) return false;
  if (!bubbleMenuRef.value) return false;
  bubbleMenuRef.value.open();
  // No mutation, no notification, no focus advance: the popover owns the
  // interaction from here (see cardActionBridge.ts).
  return true;
}

interface TrackSnapshot {
  track: Card['track'];
  started_at: string | null;
  completed_at: string | null;
}

// 'w': follows CardActions.vue's moveToReadingList/returnToTodo (the modal's
// track-switch button), not config.quickActions - it is deliberately always
// available, unlike the todo view's "Naar leeslijst" quick action (isNew only).
function switchTrack(): boolean {
  if (isDemo.value) return false;
  const before: TrackSnapshot = {
    track: props.card.track,
    started_at: props.card.started_at,
    completed_at: props.card.completed_at,
  };
  const toReadingList = before.track !== 'reading_list';
  if (toReadingList) {
    patch.mutate({
      id: props.card.id, track: 'reading_list', completed_at: null, started_at: null,
    });
  } else {
    patch.mutate({ id: props.card.id, track: 'todo', completed_at: null });
  }
  showStatusNotification({
    message: toReadingList ? 'Naar leeslijst' : 'Naar Nog te doen',
    undo: () => patch.mutate({
      id: props.card.id,
      track: before.track,
      started_at: before.started_at,
      completed_at: before.completed_at,
    }),
  });
  // The card leaves this list entirely - same "next in the pre-mutation
  // group" focus advance as the other action keys.
  focusAdjacentCard(props.card.id);
  return true;
}

// 'r': opens the card's own detail modal, cursor already in the reply field.
// CardDetailsModal only renders ReplyComposer for card.source === 'mattermost',
// hence "not consumed" for other sources. No notification, no focus advance:
// nothing has changed about the card.
function openForReply(): boolean {
  if (isDemo.value) return false;
  if (props.card.source !== 'mattermost') return false;
  requestReplyFocus(props.card.id);
  handleActivate();
  return true;
}

const cardActionRunner = { run: runCardAction, openBubblePopover, switchTrack, openForReply };

function onCardFocusIn() {
  registerCardActionRunner(cardActionRunner);
}

function onCardFocusOut(e: FocusEvent) {
  const root = e.currentTarget;
  // Focus moving between two focusable elements within the same card must
  // not unregister it - only losing focus to somewhere else does.
  if (root instanceof HTMLElement && e.relatedTarget instanceof Node && root.contains(e.relatedTarget)) {
    return;
  }
  unregisterCardActionRunner(cardActionRunner);
}

onUnmounted(() => unregisterCardActionRunner(cardActionRunner));

// ---------------------------------------------------------------------------
// Interaction handlers
// ---------------------------------------------------------------------------

function handleActivate() {
  if (props.config.markViewedOnOpen) {
    markViewed.mutate(props.card.id);
  }
  props.onOpen();
}

function handleRowClick(e: MouseEvent) {
  if (props.config.openGuard === 'anchor-only') {
    const target = e.target as HTMLElement;
    if (target.closest('a, button')) return;
    props.onOpen();
  } else {
    handleActivate();
  }
}

function onRowKey(e: KeyboardEvent) {
  if (e.key !== 'Enter') return;
  if (props.config.openGuard === 'anchor-only') {
    if (e.target !== e.currentTarget) return;
  }
  e.preventDefault();
  handleActivate();
}

// ---------------------------------------------------------------------------
// Reading-list body clamp
// ---------------------------------------------------------------------------

const expanded = ref(false);
const clamped = ref(false);
const bodyElRef = ref<HTMLElement | null>(null);

// Reading-list body element doubles as the mention-click delegation root.
function setBodyEl(el: unknown) {
  bodyElRef.value = refElement(el);
  bindMentions(el);
}

// A display: none body measures 0, so a row hidden by a search measures once it
// is shown again - and only then, or clearing a search forces a layout per row.
let clampStale = false;

function measureClamp() {
  if (props.config.bodyClamp !== 'measure') return;
  const el = bodyElRef.value;
  if (!el) return;
  if (props.hidden) {
    clampStale = true;
    return;
  }
  clampStale = false;
  if (expanded.value) {
    el.style.maxHeight = 'none';
    clamped.value = false;
    return;
  }
  el.style.maxHeight = 'none';
  const fullHeight = el.scrollHeight;
  const lineHeight = parseFloat(getComputedStyle(el).lineHeight || '0');
  if (!lineHeight) return;
  const lines = fullHeight / lineHeight;
  if (lines > 15) {
    el.style.maxHeight = `${Math.round(12 * lineHeight)}px`;
    clamped.value = true;
  } else {
    el.style.maxHeight = 'none';
    clamped.value = false;
  }
}

onMounted(() => measureClamp());
// flush: 'post' - the body has to be in the DOM before it can be measured, and
// the message arrives after the row first paints.
watch([() => props.card.id, message, expanded], () => measureClamp(), { flush: 'post' });
watch(() => props.hidden, (hidden) => {
  if (!hidden && clampStale) measureClamp();
}, { flush: 'post' });

function toggleExpanded(e: Event) {
  e.stopPropagation();
  expanded.value = !expanded.value;
}

// ---------------------------------------------------------------------------
// Aria label
// ---------------------------------------------------------------------------

const ariaLabel = computed(() =>
  props.config.ariaLabel({
    author: meta.value.author || 'onbekend',
    channel: meta.value.channel,
  }),
);

// The tour's own card: visible, pointed at, but none of its controls do anything.
const isDemo = computed(() => isOnboardingCard(props.card));

const isDimmed = computed(() => {
  if (props.config.bodyStyleVariant === 'todo') return isCompleted.value;
  return isRead.value;
});

// The grey says done or read by colour alone (WCAG 1.4.1). By track, not
// variant: Notities renders todo cards in the reading-list variant.
const stateTag = computed(() => {
  if (!isDimmed.value || props.hideStateTag) return null;
  return props.card.track === 'reading_list' ? 'Gelezen' : 'Voltooid';
});
</script>

<template>
  <Hint
    :active="!!rowHintActive"
    text="Open het gesprek"
    supporting-text="Klik een kaart om het bericht te openen."
    placement="auto"
    @close="emit('rowHintClose', $event)"
  >
    <CardShell
      :class="isDimmed ? (config.bodyStyleVariant === 'todo' ? $style.completed : $style.rowRead) : ''"
      :is-dragging="isDragging"
      :data-card-id="card.id"
      tabindex="0"
      role="article"
      :aria-label="ariaLabel"
      :aria-posinset="posInSet"
      :aria-setsize="setSize"
      :aria-busy="contentLoading ? 'true' : undefined"
      @click="handleRowClick"
      @keydown="onRowKey"
      @focusin="onCardFocusIn"
      @focusout="onCardFocusOut"
    >
      <!-- ------------------------------------------------------------------ -->
      <!-- TODO VARIANT                                                        -->
      <!-- ------------------------------------------------------------------ -->
      <template v-if="config.bodyStyleVariant === 'todo'">
        <header :class="$style.headerRow">
          <span :class="$style.sourceLabel">
            <MmSourceBreadcrumb
              :sd="sd"
              :content="cardContent"
              :content-settled="!contentLoading"
              :scheme="scheme"
              :server="serverBadge?.label"
              :server-url="serverBadge?.url"
            />
          </span>

          <nldd-tag
            v-if="showBubbledUpPill"
            color="accent"
            size="sm"
            text="Bubbled up"
          />
          <nldd-tooltip
            v-if="!contentLoading && subKind === 'bubble' && card.bubble_up_at"
            :text="new Date(card.bubble_up_at).toLocaleString()"
          >
            <nldd-tag
              color="neutral"
              size="sm"
              variant="icon-and-text"
              :icon="STAGE_ICON['bubble-up']"
              :text="`Verschijnt ${formatUntil(card.bubble_up_at)}`"
            />
          </nldd-tooltip>

          <Hint
            :active="!!actionsHintActive"
            text="Snelle acties"
            supporting-text="Hiermee zet je een bericht snel op voltooid, plan je het in, plaats je het op de backlog, of open je het in Mattermost."
            placement="auto"
            @close="emit('actionsHintClose', $event)"
          >
            <div
              :class="[$style.cardActions, contentLoading && $style.actionsHidden]"
              :inert="isDemo || contentLoading"
            >
              <template
                v-for="action in config.quickActions"
                :key="action.key"
              >
                <nldd-icon-button
                  v-if="action.show(buildCtx())"
                  size="xs"
                  appearance="neutral-transparent"
                  :icon="typeof action.icon === 'function' ? action.icon(buildCtx()) : action.icon"
                  :accessible-label="typeof action.label === 'function' ? action.label(buildCtx()) : action.label"
                  :disabled="action.disabled(buildCtx())"
                  :shortcut="quickActionHint(action)"
                  @click.stop="action.run(buildCtx())"
                />
              </template>
              <BubbleMenuButton
                ref="bubbleMenuRef"
                :card="card"
                variant="icon"
                :shortcut="shortcutFor('item.bubble')"
              />
              <nldd-icon-button
                v-if="meta.href"
                data-mm-open
                size="xs"
                appearance="neutral-transparent"
                icon="square-arrow-right-top"
                accessible-label="Open in Mattermost"
                :shortcut="shortcutFor('item.openMm')"
                :href="meta.href"
                :target="scheme === 'https' ? '_blank' : undefined"
                @click.stop
              />
            </div>
          </Hint>
        </header>

        <div :class="$style.metaRow">
          <template v-if="cardContent">
            <nldd-avatar
              size="20"
              :src="meta.authorId && card.account_id
                ? mmAvatarUrl(meta.authorId, card.account_id, cardContent.author_avatar_version)
                : undefined"
              :name="meta.author"
              :initials="initials(meta.author)"
              decorative
            />
            <span :class="$style.author">{{ meta.author }}</span>
            <span
              :class="$style.separator"
              aria-hidden="true"
            >·</span>
          </template>
          <template v-if="contentLoading">
            <span
              :class="[$style.skeleton, $style.skeletonAvatar]"
              data-testid="skeleton"
            />
            <span
              :class="[$style.skeleton, $style.skeletonAuthor]"
              data-testid="skeleton"
            />
            <span
              :class="[$style.skeleton, $style.skeletonDate]"
              data-testid="skeleton"
            />
          </template>
          <!-- The timestamp is the post's, so it waits for the post. -->
          <span
            v-else-if="!contentLoading"
            :class="$style.muted"
          >{{ formatRelative(meta.postedAt ?? card.updated_at) }}</span>
          <nldd-tag
            v-if="stateTag"
            :class="$style.stateTag"
            color="neutral"
            size="sm"
            :text="stateTag"
          />
        </div>

        <p
          v-if="meta.isMissing"
          :class="$style.tombstone"
        >
          Bericht is niet meer beschikbaar in Mattermost
        </p>
        <SafeMarkdown
          v-else-if="cardContent"
          :ref="bindMentions"
          :class="[$style.message, 'wg-prose']"
          :source="message"
          :mentions="mentions"
          :account-id="props.card.account_id"
          @click="(e: MouseEvent) => { if ((e.target as HTMLElement).closest('a')) e.stopPropagation(); }"
        />
        <div
          v-else-if="contentLoading"
          :class="$style.skeletonBody"
        >
          <span
            :class="[$style.skeleton, $style.skeletonLine]"
            data-testid="skeleton"
          />
          <span
            :class="[$style.skeleton, $style.skeletonLineShort]"
            data-testid="skeleton"
          />
        </div>
        <p
          v-else
          :class="$style.loadingBody"
        >{{ bodyPlaceholder }}</p>

        <AttachmentPreview
          :attachments="cardContent?.attachments"
          :account-id="card.account_id"
          :on-open-images="openImages"
        />

        <div
          v-if="cleanupFailed"
          :class="$style.warnPill"
        >
          <span>
            Unsave in Mattermost mislukt
            <template v-if="card.cleanup_last_error"> &middot; {{ card.cleanup_last_error }}</template>
          </span>
          <button
            type="button"
            :class="$style.retryBtn"
            :disabled="retryCleanup.isPending.value"
            @click.stop="retryCleanup.mutate(card.id)"
          >
            {{ retryCleanup.isPending.value ? 'Proberen...' : 'Opnieuw proberen' }}
          </button>
        </div>

        <div
          v-if="sd.auto_done_reason === 'externally_unsaved'"
          :class="$style.autoDoneNote"
        >
          Automatisch voltooid. Niet meer opgeslagen in Mattermost
        </div>
        <div
          v-if="sd.auto_done_reason === 'externally_deleted'"
          :class="$style.autoDoneNote"
        >
          Automatisch voltooid. Bericht verwijderd in Mattermost
        </div>

        <ImageLightbox
          v-if="lightboxOpen && currentImage"
          :src="currentImage.src"
          :alt="currentImage.alt"
          :position="lightboxPosition ?? undefined"
          :on-prev="lightboxPrev"
          :on-next="lightboxNext"
          :on-close="closeLightbox"
        />
      </template>

      <!-- ------------------------------------------------------------------ -->
      <!-- READING-LIST VARIANT                                                 -->
      <!-- ------------------------------------------------------------------ -->
      <template v-else>
        <div :class="$style.rowCrumb">
          <span :class="$style.rowCrumbItem">
            <MmSourceBreadcrumb
              :sd="meta.sd"
              :content="cardContent"
              :content-settled="!contentLoading"
              :scheme="scheme"
              :server="serverBadge?.label"
              :server-url="serverBadge?.url"
            />
          </span>
          <Hint
            :active="!!actionsHintActive"
            text="Snelle acties"
            supporting-text="Hiermee zet je een bericht snel op voltooid, plan je het in, plaats je het op de backlog, of open je het in Mattermost."
            placement="auto"
            @close="emit('actionsHintClose', $event)"
          >
            <div
              :class="[$style.rowActions, contentLoading && $style.actionsHidden]"
              :inert="contentLoading"
            >
              <template
                v-for="action in config.quickActions"
                :key="action.key"
              >
                <nldd-icon-button
                  v-if="action.show(buildCtx())"
                  size="xs"
                  appearance="neutral-transparent"
                  :icon="typeof action.icon === 'function' ? action.icon(buildCtx()) : action.icon"
                  :accessible-label="typeof action.label === 'function' ? action.label(buildCtx()) : action.label"
                  :disabled="action.disabled(buildCtx())"
                  :shortcut="quickActionHint(action)"
                  @click.stop="action.run(buildCtx())"
                />
              </template>
              <BubbleMenuButton
                ref="bubbleMenuRef"
                :card="card"
                variant="icon"
                :shortcut="shortcutFor('item.bubble')"
              />
              <nldd-icon-button
                v-if="meta.href"
                data-mm-open
                size="xs"
                appearance="neutral-transparent"
                icon="square-arrow-right-top"
                accessible-label="Open in Mattermost"
                :shortcut="shortcutFor('item.openMm')"
                :href="meta.href"
                :target="scheme === 'https' ? '_blank' : undefined"
                @click.stop
              />
            </div>
          </Hint>
        </div>

        <div :class="$style.rowMeta">
          <template v-if="cardContent">
            <nldd-avatar
              size="20"
              :src="meta.authorId && card.account_id
                ? mmAvatarUrl(meta.authorId, card.account_id, cardContent.author_avatar_version)
                : undefined"
              :name="meta.author"
              :initials="initials(meta.author)"
              decorative
            />
            <span
              v-if="meta.author"
              :class="$style.rowAuthor"
            >{{ meta.author }}</span>
            <span
              v-if="meta.author"
              :class="$style.rowSep"
              aria-hidden="true"
            >&middot;</span>
          </template>
          <template v-if="contentLoading">
            <span
              :class="[$style.skeleton, $style.skeletonAvatar]"
              data-testid="skeleton"
            />
            <span
              :class="[$style.skeleton, $style.skeletonAuthor]"
              data-testid="skeleton"
            />
            <span
              :class="[$style.skeleton, $style.skeletonDate]"
              data-testid="skeleton"
            />
          </template>
          <span
            v-else
            :class="$style.rowDate"
          >
            <template v-if="isBubbled && card.bubble_up_at">
              <nldd-icon
                :icon="STAGE_ICON['bubble-up']"
                size="16"
                aria-hidden="true"
              /> {{ formatUntil(card.bubble_up_at) }}
            </template>
            <template v-else>
              {{ formatRelative(meta.postedAt ?? card.updated_at) }}
            </template>
          </span>
          <nldd-tag
            v-if="stateTag"
            :class="$style.stateTag"
            color="neutral"
            size="sm"
            :text="stateTag"
          />
        </div>

        <p
          v-if="meta.isMissing"
          :class="$style.tombstone"
        >
          Bericht is niet meer beschikbaar in Mattermost
        </p>
        <SafeMarkdown
          v-else-if="cardContent"
          :ref="setBodyEl"
          :class="[$style.rowBody, $style.rowBodyMarkdown, 'wg-prose', 'wg-prose-clamped', expanded ? $style.rowBodyExpanded : $style.rowBodyClamped]"
          :source="message"
          :mentions="mentions"
          :account-id="props.card.account_id"
        />
        <div
          v-else-if="contentLoading"
          :class="$style.skeletonBody"
        >
          <span
            :class="[$style.skeleton, $style.skeletonLine]"
            data-testid="skeleton"
          />
          <span
            :class="[$style.skeleton, $style.skeletonLineShort]"
            data-testid="skeleton"
          />
        </div>
        <p
          v-else
          :class="$style.loadingBody"
        >{{ bodyPlaceholder }}</p>

        <button
          v-if="cardContent && (clamped || expanded)"
          type="button"
          :class="$style.rowMore"
          :aria-expanded="expanded"
          @click.stop="toggleExpanded"
        >
          {{ expanded ? 'Inklappen ↑' : 'Meer lezen ↓' }}
        </button>
      </template>

      <OwnContentBlock
        v-if="config.showNotes && card.notes"
        label="Notitie"
      >
        <p :class="$style.noteText">{{ card.notes }}</p>
      </OwnContentBlock>

      <MentionProfilePopover
        v-if="mentionPopover"
        :user="mentionPopover.user"
        :account-id="card.account_id"
        :anchor="mentionPopover.anchor"
        @close="closeMentionPopover"
      />
    </CardShell>
  </Hint>
</template>

<style module>
/* ---- Todo variant ---- */

/* Not opacity: that multiplies every child's contrast down, and secondary meta
   text and links then fall under 4.5:1. The token covers rules that restate it. */
.completed {
  color: var(--semantics-content-secondary-color);
  --semantics-content-color: var(--semantics-content-secondary-color);
}

.headerRow {
  display: flex;
  align-items: center;
  gap: var(--primitives-space-8);
}


.sourceLabel {
  flex: 1;
  font-size: var(--primitives-font-size-80);
  color: var(--semantics-content-secondary-color);
  /* clip+margin (not hidden) so the breadcrumb link focus ring isn't cut. */
  overflow: clip;
  overflow-clip-margin: 4px;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}

.cardActions {
  display: flex;
  align-items: center;
  gap: 2px;
  margin-left: auto;
  flex-shrink: 0;
}

/* The quick actions are not part of the card's click target, so the card's
   pointer stops at the group. The token covers the href variant, whose shadow
   <a> declares its own cursor from it. */
.cardActions,
.rowActions {
  cursor: default;
  --semantics-controls-link-cursor: default;
}

/* neutral-transparent hard-codes a transparent hover background, so the plate is
   painted on the host instead. display:flex first: the host is inline-block, so
   it builds a 27px line box around a 24px control and the plate would overhang. */
.cardActions > nldd-icon-button,
.rowActions > nldd-icon-button {
  display: flex;
}

.cardActions > nldd-icon-button:hover,
.rowActions > nldd-icon-button:hover {
  background: var(--semantics-buttons-neutral-tinted-background-color);
  border-radius: var(--semantics-controls-xs-corner-radius);
}





.metaRow {
  display: flex;
  align-items: center;
  gap: var(--primitives-space-8);
}

.author {
  font-weight: var(--primitives-font-weight-body-medium);
}

.muted {
  color: var(--semantics-content-secondary-color);
  font-size: var(--primitives-font-size-70);
}

.separator {
  color: var(--semantics-content-secondary-color);
  font-size: var(--primitives-font-size-70);
  user-select: none;
}

.message {
  color: var(--semantics-content-color);  /* Reading measure: prose stops at NLDD's 720px even when the card is wider. */
  max-width: var(--reading-measure);

  line-height: var(--primitives-line-height-snug);
  word-wrap: break-word;
  overflow-wrap: anywhere;
}

/* Without these a `# Kop` in a Mattermost message falls back to the UA
   default (h1 = 2em), which makes it the loudest text on the card. `em` so
   the scale follows the card's own size. */
.warnPill {
  background: var(--color-warning-bg);
  color: var(--color-warning);
  padding: var(--primitives-space-4) var(--primitives-space-8);
  border-radius: var(--primitives-corner-radius-xs);
  display: flex;
  flex-direction: column;
  gap: var(--primitives-space-4);
}

.retryBtn {
  align-self: flex-start;
  background: var(--color-warning);
  color: var(--color-primary-fg, white);
  border: none;
  padding: 2px 8px;
  border-radius: var(--primitives-corner-radius-xs);
  font-weight: var(--primitives-font-weight-body-bold);
}
.retryBtn:hover:not(:disabled) { filter: brightness(0.92); }
.retryBtn:disabled { opacity: 0.6; cursor: not-allowed; }

.autoDoneNote {
  font-size: var(--primitives-font-size-70);
  color: var(--semantics-content-secondary-color);
  font-style: italic;
}

/* Why there is no message: the post is gone, or fetching it failed. Both are
   sentences, not placeholders - the reader is done waiting. */
.tombstone,
.loadingBody {
  margin: 0;
  color: var(--semantics-content-secondary-color);
  font-style: italic;
}

/* Static, no shimmer: NLDD's design guidelines rule animation out here. The
   "this is taking long" signal is nldd-activity-indicator over the list, not
   movement in the placeholder. */
.skeleton {
  display: inline-block;
  border-radius: var(--semantics-controls-xs-corner-radius);
  background: var(--semantics-dividers-color);
}

.skeletonAvatar {
  width: 20px;
  height: 20px;
  border-radius: 50%;
}
.skeletonAuthor { width: 7rem; height: 0.8em; }
.skeletonDate { width: 4.5rem; height: 0.8em; }

/* No min-height: the bars set it, so a short message shifts the row least. */
.skeletonBody {
  display: flex;
  flex-direction: column;
  gap: var(--primitives-space-8);
  margin: 0;
}
.skeletonLine { width: 100%; height: 0.8em; }
.skeletonLineShort { width: 60%; height: 0.8em; }

/* Not removed but hidden: visibility keeps the box and drops the buttons from
   the tab order, so the actions appearing is not a second reflow. */
.actionsHidden { visibility: hidden; }

@media (max-width: 700px) {
  .separator { display: none; }
}

/* ---- Reading-list variant ---- */

/* See .completed */
.rowRead {
  color: var(--semantics-content-secondary-color);
  --semantics-content-color: var(--semantics-content-secondary-color);
}

.rowCrumb {
  display: flex;
  align-items: center;
  gap: var(--primitives-space-8);
  min-width: 0;
  font-size: var(--primitives-font-size-80);
  color: var(--semantics-content-secondary-color);
}

.rowCrumbItem {
  font-weight: var(--primitives-font-weight-body-regular);
  white-space: nowrap;
  /* see .sourceLabel: keep the breadcrumb-link focus ring visible */
  overflow: clip;
  overflow-clip-margin: 4px;
  text-overflow: ellipsis;
  /* overflow:clip is not a scroll container, so min-width stays auto and the
     item cannot shrink at all. That is what a hard cap was working around; it
     truncated at 224px with 500px+ to spare. Let it use the room it has. */
  min-width: 0;
}

.rowMeta {
  display: flex;
  align-items: center;
  gap: var(--primitives-space-8);
  min-width: 0;
}

.rowCrumb .rowActions {
  margin-left: auto;
}

.rowSep {
  color: var(--semantics-content-secondary-color);
  font-size: var(--primitives-font-size-80);
}

.rowAuthor {
  font-size: var(--primitives-font-size-80);
  color: var(--semantics-content-color);
  font-weight: var(--primitives-font-weight-body-medium);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.rowDate {
  font-size: var(--primitives-font-size-70);
  color: var(--semantics-content-secondary-color);
  --context-content-color: var(--semantics-content-secondary-color);
  white-space: nowrap;
  flex-shrink: 0;
}

.rowActions {
  display: flex;
  align-items: center;
  gap: 2px;
  flex-shrink: 0;
}


.rowBody {
  /* Reading measure: prose stops at NLDD's 720px even when the card is wider. */
  max-width: var(--reading-measure);
  position: relative;
  line-height: var(--primitives-line-height-snug);
  color: var(--semantics-content-color);
  word-wrap: break-word;
  overflow-wrap: anywhere;
}

.rowBodyClamped { overflow: hidden; }
.rowBodyExpanded { max-height: none; overflow: visible; }

.rowMore {
  /* Disclosure toggle (Toon meer/minder), like the other collapse toggles. */
  cursor: pointer;
  align-self: center;
  background: var(--semantics-surfaces-tinted-background-color);
  border: 1px solid var(--semantics-dividers-color);
  padding: var(--primitives-space-4) var(--primitives-space-16);
  font-weight: var(--primitives-font-weight-body-medium);
  color: var(--semantics-content-color);
  border-radius: var(--primitives-corner-radius-sm);
  margin-top: var(--primitives-space-8);
}
.rowMore:hover {
  background: var(--semantics-buttons-neutral-tinted-background-color);
  color: var(--semantics-links-color);
}

.stateTag { flex-shrink: 0; }

/* ---- Note block (Notities overview) ---- */

.noteText {
  margin: 0;
  white-space: pre-wrap;
}

@media (max-width: 700px) {
  .rowSep { display: none; }
}


@media (max-width: 480px) {
  .rowActions { gap: 0; }
}
</style>
