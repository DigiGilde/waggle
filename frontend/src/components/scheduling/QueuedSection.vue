<!--
  "Wacht op verzending" section, used by the focus-view and reading-list
  pages. Wraps the shared SortableSection shell so the chevron, count-pill
  and collapse-state visually match the surrounding sections.

  Only renders pending states (scheduled + sending). Failed and
  system-cancelled rows are surfaced separately by ProblemsSection so
  users can't miss them.

  Note: SortableSection (batch-3b) is not yet migrated. This component
  inlines the section shell for now; the parent route will wire the
  SortableSection wrapper once T35+ land.
-->
<script setup lang="ts">
import { computed } from 'vue';
import { useCancelScheduled, useSendNow, useSaveDraft } from '../../api/outgoingPosts';
import { OUTBOX_SECTION_ICON } from '../../lib/cardIcons';
import { useSectionCollapseState } from '../../stores/sectionCollapseState';
import type { Card, ScheduledPost } from '../../types/api';
import QueuedRow from './QueuedRow.vue';

export interface QueuedSectionProps {
  /** Scheduled + sending posts. Already filtered by caller. */
  posts: ScheduledPost[];
  /** Card lookup for row-context (channel/author/original-message). */
  cardsById: Map<string, Card>;
}

const _props = defineProps<QueuedSectionProps>();

const emit = defineEmits<{
  openCard: [cardId: string];
}>();

// QueuedSection appears in both Inbox and Leeslijst; both pages share the
// 'wacht-op-verzending' collapse-state via the same store.
const sectionState = useSectionCollapseState({ 'wacht-op-verzending': false });
const isOpen = computed(() => sectionState.open['wacht-op-verzending']);

const cancel = useCancelScheduled();
const sendNow = useSendNow();
const saveDraft = useSaveDraft();

const sectionBodyId = 'section-body-wacht-op-verzending';

/**
 * Edit-flow from a list-view (focus or reading-list):
 *   1. cancel the scheduled post (DELETE)
 *   2. on success, save its content as the card's draft
 *   3. open the card-modal so useServerDraftSync auto-loads the draft
 *
 * Cancel-first matters in the <60s lock-window: if the runner already
 * claimed the post we get 410 and stop here without leaving a stray
 * draft on the card. Late edits raise an alert; the user has to wait
 * for the (already in-flight) send to finish.
 */
function handleEdit(post: ScheduledPost) {
  // New-message rows don't render an edit affordance (QueuedRow hides it); guard
  // defensively so a stray event can never pass a null cardId downstream.
  if (post.card_id === null) return;
  const cardId = post.card_id;
  cancel.mutate(post.id, {
    onSuccess: () => {
      saveDraft.mutate(
        { cardId, content: post.content, fileRefs: post.files.map((f) => f.ref) },
        { onSuccess: () => emit('openCard', cardId) },
      );
    },
    onError: (err) => {
      const msg = (err as Error).message || '';
      if (msg.includes('410') || msg.toLowerCase().includes('sent')) {
        window.alert('Te laat. Dit bericht wordt nu verzonden, bewerken kan niet meer.');
      } else {
        window.alert(`Bewerken mislukt: ${msg || 'onbekende fout'}`);
      }
    },
  });
}
</script>

<template>
  <section
    v-if="posts.length > 0"
    :class="$style.section"
    role="region"
    aria-label="Wacht op verzending"
  >
    <button
      type="button"
      :class="$style.toggle"
      :aria-expanded="isOpen"
      :aria-controls="sectionBodyId"
      @click="sectionState.toggle('wacht-op-verzending')"
    >
      <nldd-icon v-if="isOpen" name="chevron-down-small" :class="$style.caret" size="16" aria-hidden="true" />
      <nldd-icon v-else name="chevron-right-small" :class="$style.caret" size="16" aria-hidden="true" />
      <nldd-icon :name="OUTBOX_SECTION_ICON.wacht" size="16" :class="$style.sectionIcon" aria-hidden="true" />
      <span :class="$style.label">Wacht op verzending</span>
      <span :class="$style.count">{{ posts.length }}</span>
    </button>
    <ul
      v-if="isOpen"
      :id="sectionBodyId"
      :class="$style.list"
    >
      <li
        v-for="post in posts"
        :key="post.id"
        :class="$style.item"
      >
        <QueuedRow
          :post="post"
          :card="cardsById.get(post.card_id ?? '') ?? null"
          @cancel="cancel.mutate(post.id)"
          @send-now="sendNow.mutate(post.id)"
          @edit="handleEdit(post)"
          @open-card="post.card_id && emit('openCard', post.card_id)"
        />
      </li>
    </ul>
  </section>
</template>

<style module>
.section {
  display: flex;
  flex-direction: column;
  margin-bottom: var(--primitives-space-12);
}

.toggle {
  display: flex;
  align-items: center;
  gap: var(--primitives-space-8);
  padding: var(--primitives-space-8) 0;
  background: transparent;
  border: 0;
  border-radius: var(--primitives-corner-radius-sm);
  cursor: pointer;
  font-weight: var(--primitives-font-weight-body-medium);
  color: var(--semantics-content-color);
  text-align: left;
  width: 100%;
}

.toggle:hover {
  background: var(--semantics-surfaces-base-background-color);
}

.caret {
  color: var(--semantics-content-secondary-color);
  flex-shrink: 0;
}

.sectionIcon {
  flex-shrink: 0;
}

.label {
  flex: 1;
  min-width: 0;
}

.count {
  color: var(--semantics-content-secondary-color);
  font-size: var(--primitives-font-size-70);
  padding: var(--primitives-space-4) var(--primitives-space-8);
  background: var(--semantics-surfaces-base-background-color);
  border-radius: var(--primitives-corner-radius-full);
  font-variant-numeric: tabular-nums;
}

.list {
  list-style: none;
  margin: 0;
  padding: var(--primitives-space-4) 0 0 0;
  display: flex;
  flex-direction: column;
  gap: var(--primitives-space-8);
}

.item {
  display: contents;
}
</style>
