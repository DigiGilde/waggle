<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';

import type { Card } from '../../types/api';
import { STAGE_ICON } from '../../lib/cardIcons';
import {
  useCancelCleanup, useMarkViewed, usePatchCard, useRetryCleanup, useSettings,
} from '../../api/hooks';
import { renderSafeMarkdown } from '../../lib/markdown';
import { useAccountBadge } from '../../composables/useAccountBadge';
import { useImageLightbox } from '../../composables/useImageLightbox';
import { useMentionPopover } from '../../composables/useMentionPopover';
import { useMessageMentions } from '../../composables/useMessageMentions';
import { useMmSourceMeta } from '../../composables/useMmSourceMeta';
import { mmSchemeFor } from '../../lib/mmLinks';
import { formatRelative, formatUntil } from '../../lib/timeFormat';
import AttachmentPreview from '../attachments/AttachmentPreview.vue';
import BubbleMenuButton from './BubbleMenuButton.vue';
import CardShell from './CardShell.vue';
import MmSourceBreadcrumb from './MmSourceBreadcrumb.vue';
import ImageLightbox from './ImageLightbox.vue';
import MentionProfilePopover from './MentionProfilePopover.vue';
import { initials } from './cardViewUtils';
import type { CardRowConfig, CardRowActionCtx, CardRowBuckets } from './cardListConfig';
import Hint from '../hints/Hint.vue';
import { isOnboardingCard } from '../../lib/onboardingCard';

const DAY_MS = 24 * 60 * 60 * 1000;

const props = defineProps<{
  card: Card;
  config: CardRowConfig;
  onOpen: () => void;
  subKind?: 'main' | 'bubble';
  isDragging?: boolean;
  posInSet?: number;
  setSize?: number;
  actionsHintActive?: boolean;
  rowHintActive?: boolean;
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
const meta = useMmSourceMeta(() => props.card, () => scheme.value);
const sd = computed(() => meta.value.sd);
const mentions = useMessageMentions({
  cardId: () => props.card.id,
  channelId: () => sd.value.channel_id,
  texts: () => [sd.value.message],
  permalink: () => sd.value.permalink,
  scheme: () => scheme.value,
});
const {
  popover: mentionPopover,
  bind: bindMentions,
  close: closeMentionPopover,
} = useMentionPopover(() => mentions.value);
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
// Inbox-only status pills
// ---------------------------------------------------------------------------

const showBubbledUpPill = computed(() => {
  if (props.config.statusPills !== 'inbox') return false;
  if (!props.card.bubble_up_at) return false;
  const bubbledAt = new Date(props.card.bubble_up_at).getTime();
  if (bubbledAt > Date.now()) return false;
  const within24h = Date.now() - bubbledAt < DAY_MS;
  const viewedMs = props.card.viewed_at ? new Date(props.card.viewed_at).getTime() : 0;
  const notViewedSinceBubble = viewedMs < bubbledAt;
  return within24h && notViewedSinceBubble;
});

const cleanupFailed = computed(() =>
  props.config.statusPills === 'inbox' && props.card.cleanup_status === 'failed',
);
const cleanupPending = computed(() =>
  props.config.statusPills === 'inbox'
  && (
    props.card.cleanup_status === 'running'
    || (
      props.card.cleanup_status === 'pending'
      && (
        props.card.cleanup_scheduled_at === null
        || new Date(props.card.cleanup_scheduled_at).getTime() <= Date.now()
      )
    )
  ),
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
const avatarError = ref(false);

// Reading-list body element doubles as the mention-click delegation root.
function setBodyEl(el: unknown) {
  bodyElRef.value = el instanceof HTMLElement ? el : null;
  bindMentions(el);
}

function measureClamp() {
  if (props.config.bodyClamp !== 'measure') return;
  const el = bodyElRef.value;
  if (!el) return;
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
watch([() => props.card.id, () => props.card.source_data, expanded], () => measureClamp());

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
  if (props.config.bodyStyleVariant === 'inbox') return isCompleted.value;
  return isRead.value;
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
    :class="isDimmed ? (config.bodyStyleVariant === 'inbox' ? $style.completed : $style.rowRead) : ''"
    :is-dragging="isDragging"
    :data-card-id="card.id"
    tabindex="0"
    :role="config.role"
    :aria-label="ariaLabel"
    :aria-posinset="posInSet"
    :aria-setsize="setSize"
    @click="handleRowClick"
    @keydown="onRowKey"
  >
    <!-- ------------------------------------------------------------------ -->
    <!-- INBOX VARIANT                                                        -->
    <!-- ------------------------------------------------------------------ -->
    <template v-if="config.bodyStyleVariant === 'inbox'">
      <header :class="$style.headerRow">
        <span :class="$style.sourceLabel">
          <MmSourceBreadcrumb
            :sd="sd"
            :scheme="scheme"
            :server="serverBadge?.label"
            :server-url="serverBadge?.url"
          />
        </span>

        <nldd-tag v-if="showBubbledUpPill" color="accent" size="sm" text="Bubbled up" />
        <nldd-tag
          v-if="subKind === 'bubble' && card.bubble_up_at"
          color="neutral"
          size="sm"
          variant="icon-and-text"
          :icon="STAGE_ICON['bubble-up']"
          :text="`Verschijnt ${formatUntil(card.bubble_up_at)}`"
          :title="new Date(card.bubble_up_at).toLocaleString()"
        />

        <span
          v-if="cleanupPending"
          :class="$style.cleanupPending"
          role="status"
          aria-live="polite"
          aria-label="Wordt opgeruimd bij volgende sync"
          title="Wordt opgeruimd bij volgende sync"
        >
          <nldd-icon name="arrow-2-counter-clockwise" size="xs" aria-hidden="true" :class="$style.cleanupPendingIcon" />
          <span>wordt opgeruimd</span>
        </span>

        <Hint
          :active="!!actionsHintActive"
          text="Snelle acties"
          supporting-text="Hiermee zet je een bericht snel op voltooid, plan je het in, plaats je het op de backlog, of open je het in Mattermost."
          placement="auto"
          @close="emit('actionsHintClose', $event)"
        >
        <div :class="$style.cardActions" :inert="isDemo">
          <template v-for="action in config.quickActions" :key="action.key">
            <button
              v-if="action.show(buildCtx())"
              type="button"
              :class="$style.cardAction"
              :disabled="action.disabled(buildCtx())"
              :title="typeof action.label === 'function' ? action.label(buildCtx()) : action.label"
              :aria-label="typeof action.label === 'function' ? action.label(buildCtx()) : action.label"
              @click.stop="action.run(buildCtx())"
            >
              <nldd-icon
                :name="typeof action.icon === 'function' ? action.icon(buildCtx()) : action.icon"
                size="sm"
              />
            </button>
          </template>
          <BubbleMenuButton :card="card" variant="icon" />
          <a
            v-if="meta.href"
            :href="meta.href"
            :target="scheme === 'https' ? '_blank' : undefined"
            :rel="scheme === 'https' ? 'noopener noreferrer' : undefined"
            :class="$style.cardAction"
            aria-label="Open in Mattermost"
            title="Open in Mattermost"
            @click.stop
          >
            <nldd-icon name="square-arrow-right-top" size="sm" />
          </a>
        </div>
        </Hint>
      </header>

      <div :class="$style.metaRow">
        <img
          v-if="meta.authorId && card.account_id && !avatarError"
          :class="$style.avatarImg"
          :src="`/api/mm/avatar/${meta.authorId}?v=${meta.sd.author_avatar_version ?? ''}&account_id=${card.account_id}`"
          alt=""
          loading="lazy"
          @error="avatarError = true"
        />
        <span v-else :class="$style.avatar" aria-hidden="true">
          {{ initials(sd.author_display_name || sd.author_username) }}
        </span>
        <span :class="$style.author">{{ sd.author_display_name || sd.author_username }}</span>
        <span :class="$style.separator" aria-hidden="true">·</span>
        <span :class="$style.muted">{{ formatRelative(sd.posted_at) }}</span>
      </div>

      <div
        :ref="bindMentions"
        :class="$style.message"
        v-html="renderSafeMarkdown(sd.message ?? '', mentions, props.card.account_id)"
        @click="(e) => { if ((e.target as HTMLElement).closest('a')) e.stopPropagation(); }"
      />

      <AttachmentPreview
        :attachments="sd.attachments"
        :account-id="card.account_id"
        :on-open-images="openImages"
      />

      <div v-if="cleanupFailed" :class="$style.warnPill">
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
        <div :class="$style.rowActions">
          <template v-for="action in config.quickActions" :key="action.key">
            <button
              v-if="action.show(buildCtx())"
              type="button"
              :class="$style.rowAction"
              :disabled="action.disabled(buildCtx())"
              :title="typeof action.label === 'function' ? action.label(buildCtx()) : action.label"
              :aria-label="typeof action.label === 'function' ? action.label(buildCtx()) : action.label"
              @click.stop="action.run(buildCtx())"
            >
              <nldd-icon
                :name="typeof action.icon === 'function' ? action.icon(buildCtx()) : action.icon"
                size="sm"
              />
            </button>
          </template>
          <BubbleMenuButton :card="card" variant="icon" />
          <a
            v-if="meta.href"
            :href="meta.href"
            :target="scheme === 'https' ? '_blank' : undefined"
            :rel="scheme === 'https' ? 'noopener noreferrer' : undefined"
            :class="$style.rowAction"
            title="Open in Mattermost"
            aria-label="Open in Mattermost"
            @click.stop
          >
            <nldd-icon name="square-arrow-right-top" size="sm" />
          </a>
        </div>
        </Hint>
      </div>

      <div :class="$style.rowMeta">
        <img
          v-if="meta.authorId && card.account_id && !avatarError"
          :class="$style.avatarImg"
          :src="`/api/mm/avatar/${meta.authorId}?v=${meta.sd.author_avatar_version ?? ''}&account_id=${card.account_id}`"
          alt=""
          v-bind="config.avatarSizeAttrs ? { width: '20', height: '20' } : {}"
          loading="lazy"
          @error="avatarError = true"
        />
        <span v-else :class="$style.avatar" aria-hidden="true">
          {{ initials(meta.author) }}
        </span>
        <span v-if="meta.author" :class="$style.rowAuthor">{{ meta.author }}</span>
        <span v-if="meta.author" :class="$style.rowSep" aria-hidden="true">&middot;</span>
        <span :class="$style.rowDate">
          <template v-if="isBubbled && card.bubble_up_at">
            <nldd-icon :name="STAGE_ICON['bubble-up']" size="xs" aria-hidden="true" /> {{ formatUntil(card.bubble_up_at) }}
          </template>
          <template v-else>
            {{ formatRelative(meta.postedAt ?? card.updated_at) }}
          </template>
        </span>
      </div>

      <div
        :ref="setBodyEl"
        :class="[$style.rowBody, $style.rowBodyMarkdown, expanded ? $style.rowBodyExpanded : $style.rowBodyClamped]"
        v-html="renderSafeMarkdown(meta.sd.message ?? '', mentions, props.card.account_id)"
      />

      <button
        v-if="clamped || expanded"
        type="button"
        :class="$style.rowMore"
        :aria-expanded="expanded"
        @click.stop="toggleExpanded"
      >
        {{ expanded ? 'Inklappen ↑' : 'Meer lezen ↓' }}
      </button>
    </template>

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
/* ---- Inbox variant ---- */

.completed { opacity: 0.6; }

.headerRow {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}


.sourceLabel {
  flex: 1;
  font-size: var(--text-sm);
  color: var(--semantics-content-secondary-color);
  /* clip+margin (not hidden) so the breadcrumb link focus ring isn't cut. */
  overflow: clip;
  overflow-clip-margin: 4px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cardActions {
  display: flex;
  align-items: center;
  gap: 2px;
  margin-left: auto;
  flex-shrink: 0;
}

.cardAction {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  background: transparent;
  border: 0;
  border-radius: var(--radius-sm);
  color: var(--semantics-content-secondary-color);
  cursor: pointer;
  text-decoration: none;
}

.cardAction:hover {
  background: var(--semantics-buttons-neutral-tinted-background-color);
  color: var(--semantics-content-color);
}

.cardAction:focus-visible {
  outline: 2px solid var(--color-focus);
  outline-offset: 1px;
}

.cardAction:disabled {
  opacity: 0.5;
  cursor: default;
}


.cleanupPending {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  background: var(--color-warning-bg);
  color: var(--color-warning);
  font-size: 10px;
  padding: 1px 7px;
  border-radius: var(--radius-sm);
  font-weight: var(--font-weight-semibold);
  white-space: nowrap;
}

.cleanupPendingIcon {
  animation: pulse 2s infinite;
}

@keyframes pulse {
  0%, 100% { opacity: 0.45; }
  50% { opacity: 1; }
}

@media (prefers-reduced-motion: reduce) {
  .cleanupPendingIcon {
    animation: none;
  }
}

.metaRow {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}

.avatar {
  width: 20px;
  height: 20px;
  border-radius: 50%;
  background: var(--semantics-buttons-neutral-tinted-background-color);
  color: var(--semantics-content-secondary-color);
  font-size: 9px;
  font-weight: var(--font-weight-bold);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.avatarImg {
  width: 20px;
  height: 20px;
  border-radius: 50%;
  object-fit: cover;
  flex-shrink: 0;
  background: var(--semantics-buttons-neutral-tinted-background-color);
}

.author {
  font-weight: var(--font-weight-medium);
}

.muted {
  color: var(--semantics-content-secondary-color);
  font-size: var(--text-xs);
}

.separator {
  color: var(--semantics-content-secondary-color);
  font-size: var(--text-xs);
  user-select: none;
}

.message {
  color: var(--semantics-content-color);
  font-size: var(--text-base);
  line-height: var(--line-height-normal);
  word-wrap: break-word;
  overflow-wrap: anywhere;
}

.message :global(p) { margin: 0; }
.message :global(p + p) { margin-top: 4px; }
.message :global(strong) { font-weight: var(--font-weight-bold); }
.message :global(em) { font-style: italic; }
.message :global(code) {
  font-family: var(--font-mono);
  font-size: 0.9em;
  background: var(--semantics-buttons-neutral-tinted-background-color);
  padding: 0 3px;
  border-radius: var(--radius-sm);
}
.message :global(pre) {
  font-family: var(--font-mono);
  font-size: 0.85em;
  padding: 4px 6px;
  background: var(--semantics-buttons-neutral-tinted-background-color);
  border-radius: var(--radius-sm);
  overflow-x: auto;
  margin: 4px 0;
}
.message :global(a) {
  color: var(--semantics-links-color);
  text-decoration: underline;
  word-break: break-all;
}
.message :global(ul),
.message :global(ol) {
  padding-left: var(--space-5);
  margin: 0;
}
.message :global(blockquote) {
  border-left: 2px solid var(--semantics-dividers-color);
  padding-left: var(--space-2);
  color: var(--semantics-content-secondary-color);
  margin: 0;
}

.warnPill {
  font-size: var(--text-xs);
  background: var(--color-warning-bg);
  color: var(--color-warning);
  padding: var(--space-1) var(--space-2);
  border-radius: var(--radius-sm);
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}

.retryBtn {
  align-self: flex-start;
  background: var(--color-warning);
  color: var(--color-primary-fg, white);
  border: none;
  padding: 2px 8px;
  border-radius: var(--radius-sm);
  font-size: 10px;
  font-weight: var(--font-weight-semibold);
  cursor: pointer;
}
.retryBtn:hover:not(:disabled) { filter: brightness(0.92); }
.retryBtn:disabled { opacity: 0.6; cursor: not-allowed; }

.autoDoneNote {
  font-size: var(--text-xs);
  color: var(--semantics-content-secondary-color);
  font-style: italic;
}

@media (max-width: 700px) {
  .separator { display: none; }
}

/* ---- Reading-list variant ---- */

.rowRead { opacity: 0.6; }

.rowCrumb {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
  font-size: var(--text-sm);
  color: var(--semantics-content-secondary-color);
}

.rowCrumbItem {
  font-weight: var(--font-weight-normal);
  white-space: nowrap;
  /* see .sourceLabel: keep the breadcrumb-link focus ring visible */
  overflow: clip;
  overflow-clip-margin: 4px;
  text-overflow: ellipsis;
  max-width: 14rem;
}

.rowMeta {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
}

.rowCrumb .rowActions {
  margin-left: auto;
}

.rowSep {
  color: var(--semantics-content-secondary-color);
  font-size: var(--text-sm);
}

.rowAuthor {
  font-size: var(--text-sm);
  color: var(--semantics-content-color);
  font-weight: var(--font-weight-medium);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.rowDate {
  font-size: var(--text-xs);
  color: var(--semantics-content-secondary-color);
  white-space: nowrap;
  flex-shrink: 0;
}

.rowActions {
  display: flex;
  align-items: center;
  gap: 2px;
  flex-shrink: 0;
}

.rowAction {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border: 0;
  background: transparent;
  color: var(--semantics-content-secondary-color);
  border-radius: var(--radius-sm);
  cursor: pointer;
  text-decoration: none;
}
.rowAction:hover:not(:disabled) {
  background: var(--semantics-buttons-neutral-tinted-background-color);
  color: var(--semantics-content-color);
}
.rowAction:disabled { opacity: 0.5; cursor: not-allowed; }

.rowBody {
  position: relative;
  font-size: var(--text-base);
  line-height: var(--line-height-normal);
  color: var(--semantics-content-color);
  word-wrap: break-word;
  overflow-wrap: anywhere;
}

.rowBodyClamped { overflow: hidden; }
.rowBodyExpanded { max-height: none; overflow: visible; }

.rowBodyMarkdown :global(p) { margin: 0 0 var(--space-2) 0; }
.rowBodyMarkdown :global(p:last-child) { margin-bottom: 0; }
.rowBodyMarkdown :global(strong) { font-weight: var(--font-weight-bold); }
.rowBodyMarkdown :global(em) { font-style: italic; }
.rowBodyMarkdown :global(code) {
  font-family: var(--font-mono);
  font-size: 0.9em;
  background: var(--semantics-buttons-neutral-tinted-background-color);
  padding: 1px 4px;
  border-radius: var(--radius-sm);
}
.rowBodyMarkdown :global(pre) {
  font-family: var(--font-mono);
  font-size: 0.85em;
  padding: var(--space-2) var(--space-3);
  background: var(--semantics-buttons-neutral-tinted-background-color);
  border-radius: var(--radius-sm);
  overflow-x: auto;
  margin: 0 0 var(--space-2) 0;
}
.rowBodyMarkdown :global(a) { color: var(--semantics-links-color); text-decoration: underline; }
.rowBodyMarkdown :global(ul),
.rowBodyMarkdown :global(ol) { padding-left: var(--space-5); margin: 0 0 var(--space-2) 0; }
.rowBodyMarkdown :global(li) { margin-bottom: 2px; }
.rowBodyMarkdown :global(blockquote) {
  border-left: 3px solid var(--semantics-dividers-color);
  padding-left: var(--space-3);
  color: var(--semantics-content-secondary-color);
  margin: 0 0 var(--space-2) 0;
}
.rowBodyMarkdown :global(h1),
.rowBodyMarkdown :global(h2),
.rowBodyMarkdown :global(h3),
.rowBodyMarkdown :global(h4) {
  font-size: var(--text-base);
  font-weight: var(--font-weight-semibold);
  margin: 0 0 var(--space-1) 0;
}

.rowMore {
  align-self: center;
  background: var(--semantics-surfaces-tinted-background-color);
  border: 1px solid var(--semantics-dividers-color);
  padding: var(--space-1) var(--space-4);
  font-size: var(--text-sm);
  font-weight: var(--font-weight-medium);
  color: var(--semantics-content-color);
  cursor: pointer;
  border-radius: var(--radius-md);
  margin-top: var(--space-2);
}
.rowMore:hover {
  background: var(--semantics-buttons-neutral-tinted-background-color);
  color: var(--semantics-links-color);
}

@media (max-width: 700px) {
  .rowSep { display: none; }
}

@media (max-width: 640px) {
  .rowCrumbItem { max-width: 140px; }
}

@media (max-width: 480px) {
  .rowActions { gap: 0; }
}
</style>
