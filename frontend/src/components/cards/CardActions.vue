<!--
  Card action buttons: track controls, reading-list toggle, bubble-up.
  Rendered in the card-detail modal's action section.
-->
<script setup lang="ts">
import { computed } from 'vue';

import { useCancelCleanup, usePatchCard } from '../../api/hooks';
import { scheduleCleanupToast } from '../../lib/cleanupToast';
import type { Card } from '../../types/api';
import BubbleMenuButton from './BubbleMenuButton.vue';

const props = defineProps<{
  card: Card;
  showNotes: boolean;
  showReply: boolean;
  onToggleNotes: () => void;
  onToggleReply: () => void;
}>();

const patch = usePatchCard();
const cancelCleanup = useCancelCleanup();

const isReadingList = computed(() => props.card.track === 'reading_list');
const isCompleted = computed(() => props.card.completed_at !== null);
const isStarted = computed(() => props.card.started_at !== null);

function setStage(stage: 'backlog' | 'doe-nu' | 'voltooid') {
  const now = new Date().toISOString();
  if (stage === 'backlog') {
    patch.mutate({ id: props.card.id, started_at: null, completed_at: null });
  } else if (stage === 'doe-nu') {
    patch.mutate({ id: props.card.id, started_at: now, completed_at: null });
  } else {
    const wasNotDone = !isCompleted.value;
    patch.mutate({ id: props.card.id, completed_at: now });
    if (wasNotDone && props.card.source === 'mattermost') {
      scheduleCleanupToast({
        card: props.card,
        message: 'Voltooid',
        cancel: (id) => cancelCleanup.mutateAsync(id),
      });
    }
  }
}

function moveToReadingList() {
  patch.mutate({ id: props.card.id, track: 'reading_list', completed_at: null, started_at: null });
}

function returnToInbox() {
  patch.mutate({ id: props.card.id, track: 'inbox', completed_at: null });
}

function toggleRead() {
  const now = new Date().toISOString();
  const wasUnread = !isCompleted.value;
  patch.mutate({
    id: props.card.id,
    completed_at: isCompleted.value ? null : now,
  });
  if (wasUnread && props.card.source === 'mattermost') {
    scheduleCleanupToast({
      card: props.card,
      message: 'Markeer als gelezen',
      cancel: (id) => cancelCleanup.mutateAsync(id),
    });
  }
}
</script>

<template>
  <div :class="$style.actions">
    <!-- Stage section: inbox cards only -->
    <div v-if="!isReadingList" :class="$style.section">
      <div :class="$style.sectionTitle">Status</div>
      <div :class="$style.btnGroup">
        <button
          type="button"
          :class="[$style.btn, (!isStarted && !isCompleted) ? $style.btnActive : '']"
          :disabled="patch.isPending.value || (!isStarted && !isCompleted)"
          @click="setStage('backlog')"
        >
          Backlog
        </button>
        <button
          type="button"
          :class="[$style.btn, (isStarted && !isCompleted) ? $style.btnActive : '']"
          :disabled="patch.isPending.value || (isStarted && !isCompleted)"
          @click="setStage('doe-nu')"
        >
          Doe nu
        </button>
        <button
          type="button"
          :class="[$style.btn, isCompleted ? $style.btnActive : '']"
          :disabled="patch.isPending.value || isCompleted"
          @click="setStage('voltooid')"
        >
          Voltooid
        </button>
      </div>
    </div>

    <!-- Action section: reading-list toggle, bubble-up -->
    <div v-if="!isCompleted" :class="$style.section">
      <div :class="$style.sectionTitle">Actie</div>

      <!-- Reading-list specific actions -->
      <div v-if="isReadingList" :class="$style.btnGroup">
        <button
          type="button"
          :class="[$style.btn, isCompleted ? $style.btnInfo : '']"
          :disabled="patch.isPending.value"
          @click="toggleRead"
        >
          <nldd-icon name="check-mark" size="sm" /> Markeer als gelezen
        </button>
        <BubbleMenuButton :card="card" variant="full" />
        <button
          type="button"
          :class="$style.btn"
          :disabled="patch.isPending.value"
          @click="returnToInbox"
        >
          <nldd-icon name="inbox" size="sm" /> Verplaats naar inbox
        </button>
      </div>

      <!-- Inbox card actions -->
      <div v-else :class="$style.btnGroup">
        <BubbleMenuButton :card="card" variant="full" />
        <button
          type="button"
          :class="$style.btn"
          :disabled="patch.isPending.value"
          @click="moveToReadingList"
        >
          <nldd-icon name="rectangle-stack" size="sm" /> Verplaats naar leeslijst
        </button>
      </div>
    </div>

    <!-- Completed reading-list card: offer undo (mark as unread) -->
    <div v-if="isReadingList && isCompleted" :class="$style.section">
      <div :class="$style.sectionTitle">Actie</div>
      <div :class="$style.btnGroup">
        <button
          type="button"
          :class="$style.btn"
          :disabled="patch.isPending.value"
          @click="toggleRead"
        >
          <nldd-icon name="arrow-2-counter-clockwise" size="sm" /> Ongelezen maken
        </button>
        <button
          type="button"
          :class="$style.btn"
          :disabled="patch.isPending.value"
          @click="returnToInbox"
        >
          <nldd-icon name="inbox" size="sm" /> Verplaats naar inbox
        </button>
      </div>
    </div>

    <!-- View section: toggle visibility of reply composer and notes editor.
         Button order mirrors the section order in the modal body (reply
         renders above notes). -->
    <div :class="$style.section">
      <div :class="$style.sectionTitle">Weergave</div>
      <div :class="$style.btnGroup">
        <button
          v-if="card.source === 'mattermost'"
          type="button"
          :class="$style.btn"
          :aria-pressed="showReply"
          @click="onToggleReply"
        >
          <nldd-icon
            :name="showReply ? 'eye-slash' : 'eye'"
            size="sm"
            aria-hidden="true"
          />
          {{ showReply ? 'Verberg (concept) antwoord' : 'Toon (concept) antwoord' }}
        </button>
        <button
          type="button"
          :class="$style.btn"
          :aria-pressed="showNotes"
          @click="onToggleNotes"
        >
          <nldd-icon
            :name="showNotes ? 'eye-slash' : 'eye'"
            size="sm"
            aria-hidden="true"
          />
          {{ showNotes ? 'Verberg mijn notities' : 'Toon mijn notities' }}
        </button>
      </div>
    </div>
  </div>
</template>

<style module>
.actions {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  padding: var(--space-4);
  border-top: 1px solid var(--semantics-dividers-color);
  background: var(--semantics-surfaces-tinted-background-color);
  border-radius: var(--radius-md);
}

.section {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.sectionTitle {
  font-size: var(--text-xs);
  color: var(--semantics-content-secondary-color);
  text-transform: uppercase;
  letter-spacing: 0.04em;
  font-weight: var(--font-weight-semibold);
}

.btnGroup {
  display: flex;
  gap: var(--space-2);
  flex-wrap: wrap;
  align-items: center;
}

.btn {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  background: var(--semantics-surfaces-background-color);
  border: 1px solid var(--semantics-dividers-color);
  color: var(--semantics-content-color);
  font-size: var(--text-sm);
  padding: var(--space-2) var(--space-3);
  border-radius: var(--radius-md);
  cursor: pointer;
  transition: background var(--transition-fast), border-color var(--transition-fast);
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

.btnInfo {
  background: var(--semantics-buttons-neutral-tinted-background-color);
  border-color: var(--semantics-dividers-color);
}
</style>
