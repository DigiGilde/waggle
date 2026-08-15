<!--
  Verzendproblemen banner - only rendered when failed or system-cancelled
  rows exist. Not collapse-able: a failed send shouldn't disappear without
  an explicit user action.

  "Gelezen, verberg" clears sent + cancelled + failed rows in one shot;
  the banner disappears once nothing is left. Per-row "Opnieuw"-button
  loads the failed post's content as a draft on the card and opens the
  modal so the user can revise and reschedule.
-->
<script setup lang="ts">

import { useCancelScheduled, useSaveDraft, useSendNow, useWipeDone } from '../../api/outgoingPosts';
import type { CardContentLookup } from '../../api/cardContent';
import { useRestoreConcept } from '../../composables/useRestoreConcept';
import type { ScheduledPost } from '../../types/api';
import type { Card } from '../../types/api';
import QueuedRow from './QueuedRow.vue';

export interface ProblemsSectionProps {
  /** Failed + cancelled posts. Already filtered by caller. */
  posts: ScheduledPost[];
  cardsById: Map<string, Card>;
  /** Content for the cards those posts reply to (see api/cardContent). */
  content: CardContentLookup;
}

const _props = defineProps<ProblemsSectionProps>();

const emit = defineEmits<{
  openCard: [cardId: string];
}>();

const cancel = useCancelScheduled();
const sendNow = useSendNow();
const wipe = useWipeDone();
const saveDraft = useSaveDraft();
// New-message rows have no card to retry through; "Zet terug naar concept"
// recreates a new-message concept from the row instead.
const { restore, restoreState } = useRestoreConcept();

/**
 * Retry-flow voor failed/cancelled posts: zet de tekst als draft op de
 * kaart en open de kaart-modal. De composer pakt het concept op via
 * useServerDraftSync. De gebruiker reviseert en plant opnieuw in. We
 * laten de oorspronkelijke failed-rij staan; "Gelezen, verberg" ruimt
 * 'm later op.
 */
function handleRetry(post: ScheduledPost) {
  // New-message rows don't render a retry affordance (QueuedRow hides it); guard
  // defensively so a stray event can never pass a null cardId downstream.
  if (post.card_id === null) return;
  const cardId = post.card_id;
  saveDraft.mutate(
    { cardId, content: post.content, fileRefs: post.files.map((f) => f.ref) },
    { onSuccess: () => emit('openCard', cardId) },
  );
}
</script>

<template>
  <section
    v-if="posts.length > 0"
    :class="$style.section"
    role="region"
    aria-label="Verzendproblemen"
  >
    <header :class="$style.header">
      <nldd-icon name="exclamation-triangle" :class="$style.icon" size="16" aria-hidden="true" />
      <span :class="$style.title">Verzendproblemen ({{ posts.length }})</span>
      <button
        type="button"
        :class="$style.wipeBtn"
        :disabled="wipe.isPending.value"
        @click="wipe.mutate()"
      >
        Gelezen, verberg
      </button>
    </header>
    <ul :class="$style.list">
      <li
        v-for="p in posts"
        :key="p.id"
      >
        <QueuedRow
          :post="p"
          :card="cardsById.get(p.card_id ?? '') ?? null"
          :card-content="p.card_id ? content.content(p.card_id) : null"
          :restore-state="restoreState(p.id)"
          @cancel="cancel.mutate(p.id)"
          @send-now="sendNow.mutate(p.id)"
          @edit="handleRetry(p)"
          @open-card="p.card_id && emit('openCard', p.card_id)"
          @restore="restore(p)"
        />
      </li>
    </ul>
  </section>
</template>

<style module>
.section {
  border: 1px solid var(--semantics-content-critical-color);
  border-radius: var(--primitives-corner-radius-sm);
  background: color-mix(in srgb, var(--semantics-content-critical-color) 6%, var(--semantics-surfaces-base-background-color));
  padding: var(--primitives-space-8);
  margin-bottom: var(--primitives-space-12);
  display: flex;
  flex-direction: column;
  gap: var(--primitives-space-8);
}

.header {
  display: flex;
  align-items: center;
  gap: var(--primitives-space-8);
}

.icon {
  color: var(--semantics-content-critical-color);
  flex-shrink: 0;
}

.title {
  font-weight: var(--primitives-font-weight-body-bold);
  color: var(--semantics-content-color);
  flex: 1;
}

.wipeBtn {
  background: transparent;
  border: 1px solid var(--semantics-dividers-color);
  color: var(--semantics-content-color);
  padding: var(--primitives-space-4) var(--primitives-space-8);
  border-radius: var(--primitives-corner-radius-xs);
}

.wipeBtn:hover:not(:disabled) {
  background: var(--semantics-buttons-neutral-tinted-background-color);
}

.wipeBtn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: var(--primitives-space-4);
}
</style>
