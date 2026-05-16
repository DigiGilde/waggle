<!--
  Kanban/focus card view. Renders a Mattermost saved-message card with
  status pills, avatar, formatted body and quick-action buttons.
-->
<script setup lang="ts">
import { computed, ref } from 'vue';

import type { Card } from '../../types/api';
import {
  useCancelCleanup, useMarkViewed, usePatchCard, useRetryCleanup, useSettings,
} from '../../api/hooks';
import { renderSafeMarkdown } from '../../lib/markdown';
import { useImageLightbox } from '../../composables/useImageLightbox';
import { useMmSourceMeta } from '../../composables/useMmSourceMeta';
import { scheduleCleanupToast } from '../../lib/cleanupToast';
import { mmSchemeFor } from '../../lib/mmLinks';
import { formatRelative, formatUntil } from '../../lib/timeFormat';
import AttachmentPreview from '../attachments/AttachmentPreview.vue';
import BubbleMenuButton from './BubbleMenuButton.vue';
import CardShell from './CardShell.vue';
import MmSourceBreadcrumb from './MmSourceBreadcrumb.vue';
import ImageLightbox from './ImageLightbox.vue';
import { initials } from './cardViewUtils';

const DAY_MS = 24 * 60 * 60 * 1000;

const props = defineProps<{
  card: Card;
  onClick: () => void;
  /** Visual context from sub-section (bubble-up). */
  subKind?: 'main' | 'bubble';
  isDragging?: boolean;
  // aria-posinset / aria-setsize: position within column for screen-readers.
  posInSet?: number;
  setSize?: number;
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

// BUBBLED UP pill: card came back from bubble-up. Visible while the card is
// recently back (<24h) AND the user hasn't (re-)opened it since the bubble-up.
const showBubbledUpPill = computed(() => {
  if (!props.card.bubble_up_at) return false;
  const bubbledAt = new Date(props.card.bubble_up_at).getTime();
  if (bubbledAt > Date.now()) return false; // not yet bubbled up
  const within24h = Date.now() - bubbledAt < DAY_MS;
  const viewedMs = props.card.viewed_at ? new Date(props.card.viewed_at).getTime() : 0;
  const notViewedSinceBubble = viewedMs < bubbledAt;
  return within24h && notViewedSinceBubble;
});

// Lifecycle-state buckets used to drive which quick-action icons are shown.
// Mirrors the partitioning in partitionInboxSections() so the inline icons
// match the section the card actually lives in.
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

// Quick-action handlers used by the inline icons in the card header.
// Both clear bubble_up_at so the action also "pops" a pending bubble when
// invoked from the Bubble-up section.
function moveToDoeNu() {
  patch.mutate({
    id: props.card.id,
    started_at: new Date().toISOString(),
    completed_at: null,
    bubble_up_at: null,
  });
}

function moveToBacklog() {
  patch.mutate({
    id: props.card.id,
    started_at: null,
    completed_at: null,
    bubble_up_at: null,
  });
}

const cleanupFailed = computed(() => props.card.cleanup_status === 'failed');
// Show "wordt opgeruimd" only after the 10s undo window has elapsed AND when
// the tick-loop is actively running, OR when the card is still pending past
// its scheduled_at.
const cleanupPending = computed(() =>
  props.card.cleanup_status === 'running'
  || (
    props.card.cleanup_status === 'pending'
    && (
      props.card.cleanup_scheduled_at === null
      // Date.now() intentional: determines whether cleanup deadline has passed
      || new Date(props.card.cleanup_scheduled_at).getTime() <= Date.now()
    )
  )
);


const mmUrl = computed(() => meta.value.href);

function handleActivate() {
  // Update viewed_at on every click -- the pill logic uses this to hide
  // NEW/BUBBLED-UP pills on first interaction.
  markViewed.mutate(props.card.id);
  props.onClick();
}

function handleKey(e: KeyboardEvent) {
  if (e.key === 'Enter') {
    e.preventDefault();
    handleActivate();
  }
}

// Avatar fallback: set to true when the <img> fails to load. Reactive state
// instead of DOM-mutation - strict CSP blocks inline-style writes, and a
// class-rule's display: inline-flex would override the HTML5 `hidden`
// attribute anyway.
const authorAvatarError = ref(false);
</script>

<template>
  <CardShell
    :class="isCompleted ? $style.completed : ''"
    :is-dragging="isDragging"
    :data-card-id="card.id"
    tabindex="0"
    role="button"
    :aria-label="`Mattermost bericht van ${sd.author_display_name}`"
    :aria-posinset="posInSet"
    :aria-setsize="setSize"
    @click="handleActivate"
    @keydown="handleKey"
  >
    <!-- Header row: source icon, breadcrumb, status pills, actions -->
    <header :class="$style.headerRow">
      <span :class="[$style.sourceIcon, $style.sourceMM]" aria-hidden="true">M</span>
      <span :class="$style.sourceLabel">
        <MmSourceBreadcrumb :sd="sd" :scheme="scheme" />
      </span>

      <!-- Status pills -->
      <span v-if="showBubbledUpPill" :class="$style.bubbledBadge">bubbled up</span>
      <!-- Bubble-up time inline: only shown when the card is in the bubble-up
           sub-section (otherwise redundant -- card is visible anyway). -->
      <span
        v-if="subKind === 'bubble' && card.bubble_up_at"
        :class="$style.bubbleInlineHint"
        :title="new Date(card.bubble_up_at).toLocaleString()"
      >
        <nldd-icon name="moon" size="xs" aria-hidden="true" /> verschijnt {{ formatUntil(card.bubble_up_at) }}
      </span>

      <!-- Cleanup-pending pill -->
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

      <!-- Quick-action icons. Which icons appear depends on the section the
           card lives in: each icon represents a transition AWAY from the
           current state, so the icon for the current section is omitted.
           Bubble-up cards (future) only get voltooi + bubble + open-mm. -->
      <div :class="$style.cardActions">
        <!-- Naar doe-nu: shown on Nieuw, Backlog, Bubble-up, Voltooid. -->
        <button
          v-if="isNew || isBacklog || isBubbleFuture || isCompleted"
          type="button"
          :class="$style.cardAction"
          :disabled="patch.isPending.value"
          title="Naar doe nu"
          aria-label="Naar doe nu"
          @click.stop="moveToDoeNu"
        >
          <nldd-icon name="eye" size="sm" />
        </button>

        <!-- Naar leeslijst: only on Nieuw (triage). Cards in Doe-nu / Backlog /
             Bubble-up / Voltooid don't get this inline; the modal still has it. -->
        <button
          v-if="isNew"
          type="button"
          :class="$style.cardAction"
          :disabled="patch.isPending.value"
          title="Naar leeslijst"
          aria-label="Naar leeslijst"
          @click.stop="patch.mutate({ id: card.id, track: 'reading_list' })"
        >
          <nldd-icon name="rectangle-stack" size="sm" />
        </button>

        <!-- Naar backlog: shown on Nieuw, Doe-nu, Bubble-up, Voltooid.
             Nieuw uses markViewed (sets viewed_at); the others patch
             started_at/completed_at/bubble_up_at directly. -->
        <button
          v-if="isNew"
          type="button"
          :class="$style.cardAction"
          :disabled="markViewed.isPending.value"
          title="Naar backlog"
          aria-label="Naar backlog"
          @click.stop="markViewed.mutate(card.id)"
        >
          <nldd-icon name="inbox" size="sm" />
        </button>
        <button
          v-else-if="isDoeNu || isBubbleFuture || isCompleted"
          type="button"
          :class="$style.cardAction"
          :disabled="patch.isPending.value"
          title="Naar backlog"
          aria-label="Naar backlog"
          @click.stop="moveToBacklog"
        >
          <nldd-icon name="inbox" size="sm" />
        </button>

        <button
          v-if="card.completed_at === null"
          type="button"
          :class="$style.cardAction"
          :disabled="patch.isPending.value"
          title="Voltooi"
          aria-label="Voltooi"
          @click.stop="() => {
            patch.mutate({ id: card.id, completed_at: new Date().toISOString() });
            if (card.source === 'mattermost') {
              scheduleCleanupToast({
                card,
                message: 'Voltooid',
                cancel: (id) => cancelCleanup.mutateAsync(id),
              });
            }
          }"
        >
          <nldd-icon name="check-mark" size="sm" />
        </button>

        <BubbleMenuButton :card="card" variant="icon" />

        <a
          v-if="mmUrl"
          :href="mmUrl"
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
    </header>

    <!-- Meta row: avatar + author + timestamp -->
    <div :class="$style.metaRow">
      <img
        v-if="sd.author_id && !authorAvatarError"
        :class="$style.avatarImg"
        :src="`/api/mm/avatar/${sd.author_id}?v=${sd.author_avatar_version ?? ''}`"
        alt=""
        loading="lazy"
        @error="authorAvatarError = true"
      />
      <span
        v-else
        :class="$style.avatar"
        aria-hidden="true"
      >
        {{ initials(sd.author_display_name || sd.author_username) }}
      </span>
      <span :class="$style.author">{{ sd.author_display_name || sd.author_username }}</span>
      <span :class="$style.separator" aria-hidden="true">·</span>
      <span :class="$style.muted">{{ formatRelative(sd.posted_at) }}</span>
    </div>

    <!-- Message body - v-html safe: renderSafeMarkdown applies DOMPurify -->
    <!-- CSS `.message` clamped to 3 lines so long posts don't blow up the card. -->
    <!-- Anchors inside the rendered body open in a new tab (target=_blank
         set by renderSafeMarkdown's afterSanitizeAttributes hook). Clicks on
         anchors are stopped from bubbling to avoid opening the modal. -->
    <div
      :class="$style.message"
      v-html="renderSafeMarkdown(sd.message ?? '')"
      @click="(e) => { if ((e.target as HTMLElement).closest('a')) e.stopPropagation(); }"
    />

    <AttachmentPreview :attachments="sd.attachments" :on-open-images="openImages" />

    <!-- Cleanup-failed warning -->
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
      Automatisch voltooid - niet meer opgeslagen in Mattermost
    </div>

    <div
      v-if="sd.auto_done_reason === 'externally_deleted'"
      :class="$style.autoDoneNote"
    >
      Automatisch voltooid - bericht verwijderd in Mattermost
    </div>

    <!-- Image lightbox -->
    <ImageLightbox
      v-if="lightboxOpen && currentImage"
      :src="currentImage.src"
      :alt="currentImage.alt"
      :position="lightboxPosition ?? undefined"
      :on-prev="lightboxPrev"
      :on-next="lightboxNext"
      :on-close="closeLightbox"
    />
  </CardShell>
</template>

<style module>
/* Outer card-shell (background, border, hover/focus, padding, layout) lives
 * in CardShell.vue. Only card-specific styling stays here. */

/* Voltooid: dim the whole card to match the Gelezen-styling on ReadingListRow,
 * signalling "in-actief" consistently across inbox + leeslijst. */
.completed { opacity: 0.6; }

.headerRow {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}

.sourceIcon {
  width: 18px;
  height: 18px;
  border-radius: var(--radius-sm);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: white;
  font-size: 11px;
  font-weight: var(--font-weight-bold);
  flex-shrink: 0;
}
.sourceMM { background: var(--color-source-mattermost); }

.sourceLabel {
  flex: 1;
  font-size: var(--text-sm);
  color: var(--semantics-content-secondary-color);
  overflow: hidden;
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
  width: 26px;
  height: 26px;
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

.bubbledBadge {
  background: var(--color-accent, #6b46c1);
  color: var(--color-primary-fg);
  font-size: 10px;
  padding: 1px 7px;
  border-radius: var(--radius-sm);
  font-weight: var(--font-weight-bold);
  text-transform: uppercase;
  letter-spacing: 0.05em;
}

.bubbleHint {
  font-size: var(--text-xs);
  color: var(--semantics-content-secondary-color);
  font-style: italic;
}

/* Match sizing met .bubbledBadge. */
.bubbleInlineHint {
  font-size: 10px;
  color: var(--semantics-content-secondary-color);
  background: var(--semantics-buttons-neutral-tinted-background-color);
  padding: 1px 7px;
  border-radius: var(--radius-sm);
  white-space: nowrap;
  font-weight: var(--font-weight-semibold);
  letter-spacing: 0.04em;
}

/* Cleanup-pending pill: lines up visually with the other badges so the row
   of status-pills reads consistently. Uses warning-colors for "transient
   state, about to resolve" (unsave fires at next sync tick, ~30s). */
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
  text-transform: uppercase;
  letter-spacing: 0.05em;
  white-space: nowrap;
}

/* Pulse the icon (not the whole pill) -- keeps the text legible and
   communicates "work in progress". */
.cleanupPendingIcon {
  animation: pulse 2s infinite;
}

@keyframes pulse {
  0%, 100% { opacity: 0.45; }
  50% { opacity: 1; }
}

/* Respect user's motion preference -- disable the pulse. The pill remains
   clearly visible via its warning-colors background. */
@media (prefers-reduced-motion: reduce) {
  .cleanupPendingIcon {
    animation: none;
  }
}

.threadHint {
  font-size: var(--text-xs);
  color: var(--semantics-content-secondary-color);
  font-style: italic;
}
.threadHint::before { content: "-> "; }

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

/* Markdown in preview-body: compact gehouden. */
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

.attachmentRow {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}

.attachmentThumb {
  height: 80px;
  max-width: 100%;
  object-fit: cover;
  border-radius: var(--radius-sm);
  border: 1px solid var(--semantics-dividers-color);
  background: var(--semantics-buttons-neutral-tinted-background-color);
}

.attachmentMore {
  font-size: var(--text-xs);
  color: var(--semantics-content-secondary-color);
  background: var(--semantics-buttons-neutral-tinted-background-color);
  padding: 2px 8px;
  border-radius: var(--radius-sm);
  font-weight: var(--font-weight-semibold);
}

.fileChipRow {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-1);
}

.fileChip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 100%;
  padding: 2px 8px;
  background: var(--semantics-buttons-neutral-tinted-background-color);
  color: var(--semantics-content-secondary-color);
  border: 1px solid var(--semantics-dividers-color);
  border-radius: var(--radius-sm);
  font-size: var(--text-xs);
  text-decoration: none;
  line-height: 1.4;
}
.fileChip:hover {
  background: var(--semantics-surfaces-tinted-background-color);
  color: var(--semantics-content-color);
  border-color: var(--semantics-links-color);
}

.fileChipName {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 180px;
}

.headerLink {
  margin-left: auto;
  color: var(--semantics-content-secondary-color);
  display: inline-flex;
  padding: 4px;
  border-radius: var(--radius-sm);
  text-decoration: none;
}
.headerLink:hover {
  color: var(--semantics-links-color);
  background: var(--semantics-buttons-neutral-tinted-background-color);
}

.metaLink {
  margin-left: auto;
  color: var(--semantics-content-secondary-color);
  display: inline-flex;
  padding: 2px;
  border-radius: var(--radius-sm);
  background: transparent;
  border: none;
  cursor: pointer;
  font: inherit;
  line-height: 0;
}
.metaLink:hover {
  color: var(--semantics-content-color);
  background: var(--semantics-surfaces-tinted-background-color);
}

/* Verberg separator-dot op smal scherm (voorkomt zwevende dot bij wrap). */
@media (max-width: 700px) {
  .separator { display: none; }
}
</style>
