<!--
  Card action buttons: status row + action row.

  Status row mirrors the precedence used by partitionInboxSections() so the
  active button matches the section the card visually lives in. Inbox cards
  get Doe nu / Nieuw / Backlog / Bubble-up / Voltooid; reading-list cards
  get Ongelezen / Bubble-up / Gelezen. Action row holds the notes toggle plus
  the track-switch button at the end.
-->
<script setup lang="ts">
import { computed } from 'vue';

import { useCancelCleanup, usePatchCard } from '../../api/hooks';
import { scheduleCleanupToast } from '../../lib/cleanupToast';
import { OVERVIEW_ICON, STAGE_ICON, TRACK_ICON } from '../../lib/cardIcons';
import type { Card } from '../../types/api';
import BubbleMenuButton from './BubbleMenuButton.vue';

const props = defineProps<{
  card: Card;
  showNotes: boolean;
  onToggleNotes: () => void;
  // Called after the card is marked completed (Voltooid / Gelezen) so the
  // modal can close in one click instead of mark-then-close.
  onCompleted?: () => void;
}>();

const patch = usePatchCard();
const cancelCleanup = useCancelCleanup();

const isReadingList = computed(() => props.card.track === 'reading_list');
const isCompleted = computed(() => props.card.completed_at !== null);

// Active status for inbox cards. Mirrors partitionInboxSections() precedence
// minus the modal-specific Nieuw caveat: viewed_at is set the moment the user
// opens the modal, so Nieuw is normally inactive here -- the button exists
// as a "mark as new again" reset.
type InboxStage = 'nieuw' | 'backlog' | 'doe-nu' | 'bubble-up' | 'voltooid';
const activeStage = computed<InboxStage>(() => {
  if (props.card.completed_at !== null) return 'voltooid';
  const bubbleMs = props.card.bubble_up_at ? Date.parse(props.card.bubble_up_at) : null;
  if (bubbleMs !== null && bubbleMs > Date.now()) return 'bubble-up';
  if (bubbleMs !== null && bubbleMs <= Date.now()) return 'doe-nu';
  if (props.card.started_at !== null) return 'doe-nu';
  if (props.card.viewed_at === null) return 'nieuw';
  return 'backlog';
});

type ReadingStage = 'ongelezen' | 'bubble-up' | 'gelezen';
const activeReadingStage = computed<ReadingStage>(() => {
  if (props.card.completed_at !== null) return 'gelezen';
  const bubbleMs = props.card.bubble_up_at ? Date.parse(props.card.bubble_up_at) : null;
  if (bubbleMs !== null && bubbleMs > Date.now()) return 'bubble-up';
  return 'ongelezen';
});

function completeWithCleanup() {
  const wasNotDone = !isCompleted.value;
  patch.mutate({ id: props.card.id, completed_at: new Date().toISOString() });
  if (wasNotDone && props.card.source === 'mattermost') {
    scheduleCleanupToast({
      card: props.card,
      message: isReadingList.value ? 'Gelezen' : 'Voltooid',
      cancel: (id) => cancelCleanup.mutateAsync(id),
    });
  }
  props.onCompleted?.();
}

function setStage(stage: Exclude<InboxStage, 'bubble-up'>) {
  if (stage === 'nieuw') {
    patch.mutate({
      id: props.card.id,
      started_at: null,
      completed_at: null,
      bubble_up_at: null,
      viewed_at: null,
    });
  } else if (stage === 'backlog') {
    patch.mutate({
      id: props.card.id,
      started_at: null,
      completed_at: null,
      bubble_up_at: null,
    });
  } else if (stage === 'doe-nu') {
    patch.mutate({
      id: props.card.id,
      started_at: new Date().toISOString(),
      completed_at: null,
      bubble_up_at: null,
    });
  } else {
    completeWithCleanup();
  }
}

function setReadingStage(stage: Exclude<ReadingStage, 'bubble-up'>) {
  if (stage === 'ongelezen') {
    patch.mutate({ id: props.card.id, completed_at: null });
  } else {
    completeWithCleanup();
  }
}

function moveToReadingList() {
  patch.mutate({ id: props.card.id, track: 'reading_list', completed_at: null, started_at: null });
}

function returnToInbox() {
  patch.mutate({ id: props.card.id, track: 'inbox', completed_at: null });
}
</script>

<template>
  <div :class="$style.actions">
    <!-- Status row: inbox cards. 5 stages mirror partitionInboxSections. -->
    <div v-if="!isReadingList" :class="$style.section">
      <div :class="$style.sectionTitle">Status</div>
      <div :class="$style.btnGroup">
        <button
          type="button"
          :class="[$style.btn, activeStage === 'doe-nu' ? $style.btnActive : '']"
          :disabled="patch.isPending.value || activeStage === 'doe-nu'"
          @click="setStage('doe-nu')"
        >
          <nldd-icon :name="STAGE_ICON['doe-nu']" size="16" aria-hidden="true" />
          Doe nu
        </button>
        <button
          type="button"
          :class="[$style.btn, activeStage === 'nieuw' ? $style.btnActive : '']"
          :disabled="patch.isPending.value || activeStage === 'nieuw'"
          @click="setStage('nieuw')"
        >
          <nldd-icon :name="STAGE_ICON.nieuw" size="16" aria-hidden="true" />
          Nieuw
        </button>
        <button
          type="button"
          :class="[$style.btn, activeStage === 'backlog' ? $style.btnActive : '']"
          :disabled="patch.isPending.value || activeStage === 'backlog'"
          @click="setStage('backlog')"
        >
          <nldd-icon :name="STAGE_ICON.backlog" size="16" aria-hidden="true" />
          Backlog
        </button>
        <BubbleMenuButton :card="card" variant="full" />
        <button
          type="button"
          :class="[$style.btn, activeStage === 'voltooid' ? $style.btnActive : '']"
          :disabled="patch.isPending.value || activeStage === 'voltooid'"
          @click="setStage('voltooid')"
        >
          <nldd-icon :name="STAGE_ICON.voltooid" size="16" aria-hidden="true" />
          Voltooid
        </button>
      </div>
    </div>

    <!-- Status row: reading-list cards. 3 stages. -->
    <div v-else :class="$style.section">
      <div :class="$style.sectionTitle">Status</div>
      <div :class="$style.btnGroup">
        <button
          type="button"
          :class="[$style.btn, activeReadingStage === 'ongelezen' ? $style.btnActive : '']"
          :disabled="patch.isPending.value || activeReadingStage === 'ongelezen'"
          @click="setReadingStage('ongelezen')"
        >
          <nldd-icon :name="STAGE_ICON.ongelezen" size="16" aria-hidden="true" />
          Ongelezen
        </button>
        <BubbleMenuButton :card="card" variant="full" />
        <button
          type="button"
          :class="[$style.btn, activeReadingStage === 'gelezen' ? $style.btnActive : '']"
          :disabled="patch.isPending.value || activeReadingStage === 'gelezen'"
          @click="setReadingStage('gelezen')"
        >
          <nldd-icon :name="STAGE_ICON.gelezen" size="16" aria-hidden="true" />
          Gelezen
        </button>
      </div>
    </div>

    <!-- Action row: view-toggles + track-switch (last). -->
    <div :class="$style.section">
      <div :class="$style.sectionTitle">Actie</div>
      <div :class="$style.btnGroup">
        <button
          type="button"
          :class="$style.btn"
          :aria-pressed="showNotes"
          @click="onToggleNotes"
        >
          <nldd-icon :name="OVERVIEW_ICON.notes" size="16" aria-hidden="true" />
          {{ showNotes ? 'Verberg mijn notities' : 'Toon mijn notities' }}
        </button>
        <button
          v-if="!isReadingList"
          type="button"
          :class="$style.btn"
          :disabled="patch.isPending.value"
          @click="moveToReadingList"
        >
          <nldd-icon :name="TRACK_ICON.reading_list" size="16" /> Verplaats naar leeslijst
        </button>
        <button
          v-else
          type="button"
          :class="$style.btn"
          :disabled="patch.isPending.value"
          @click="returnToInbox"
        >
          <nldd-icon :name="TRACK_ICON.inbox" size="16" /> Verplaats naar inbox
        </button>
      </div>
    </div>
  </div>
</template>

<style module>
.actions {
  display: flex;
  flex-direction: column;
  gap: var(--primitives-space-16);
  padding: var(--primitives-space-16);
  border-top: 1px solid var(--semantics-dividers-color);
  background: var(--semantics-surfaces-tinted-background-color);
  border-radius: var(--primitives-corner-radius-sm);
}

.section {
  display: flex;
  flex-direction: column;
  gap: var(--primitives-space-8);
}

.sectionTitle {
  font-size: var(--primitives-font-size-70);
  color: var(--semantics-content-secondary-color);
  text-transform: uppercase;
  letter-spacing: 0.04em;
  font-weight: var(--primitives-font-weight-body-bold);
}

.btnGroup {
  display: flex;
  gap: var(--primitives-space-8);
  flex-wrap: wrap;
  align-items: center;
}

.btn {
  display: inline-flex;
  align-items: center;
  gap: var(--primitives-space-8);
  background: var(--semantics-surfaces-base-background-color);
  border: 1px solid var(--semantics-dividers-color);
  color: var(--semantics-content-color);
  padding: var(--primitives-space-8) var(--primitives-space-12);
  border-radius: var(--primitives-corner-radius-sm);
  cursor: pointer;
  transition: background var(--primitives-transition-duration-fast) var(--primitives-transition-easing-default), border-color var(--primitives-transition-duration-fast) var(--primitives-transition-easing-default);
}
.btn:hover:not(:disabled) {
  background: var(--semantics-buttons-neutral-tinted-background-color);
  border-color: var(--semantics-dividers-color);
}
.btn:disabled { opacity: 0.5; cursor: not-allowed; }

.btnActive {
  background: var(--semantics-links-color);
  color: var(--color-primary-fg);
  border-color: var(--semantics-links-color);
}
.btnActive:hover:not(:disabled) { background: var(--semantics-links-color); }
</style>
