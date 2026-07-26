<!--
  Strip rendered above the composer in CardView modal. Shows scheduled +
  cancelled + failed posts for THIS card, with inline actions per row.

  Hidden when no scheduled posts exist (no visual noise).

  Note: despite the name, this is not a dialog/modal itself - it is a strip
  rendered inside the CardView modal. No focus-trap needed here.
-->
<script setup lang="ts">
import { computed } from 'vue';
import {
  useCancelScheduled,
  useScheduledPostsForCard,
  useSendNow,
} from '../../api/outgoingPosts';
import { formatScheduleLabel, formatTimeUntil } from '../../lib/scheduledTime';
import type { ScheduledPost } from '../../types/api';

export interface ScheduledStripModalProps {
  cardId: string;
}

const props = defineProps<ScheduledStripModalProps>();

const emit = defineEmits<{
  /** Called when the user clicks the pencil on a row. The parent typically
   * cancels the post and loads the content back into the composer. */
  edit: [post: ScheduledPost];
}>();

const { data } = useScheduledPostsForCard(props.cardId);
const cancel = useCancelScheduled();
const sendNow = useSendNow();

const items = computed(() => data.value?.items ?? []);
</script>

<template>
  <div v-if="items.length > 0" :class="$style.strip" data-testid="scheduled-strip">
    <div :class="$style.heading">Wacht op verzending</div>
    <ul :class="$style.list">
      <li
        v-for="p in items"
        :key="p.id"
        :class="$style.row"
        :data-state="p.state"
      >
        <div :class="$style.timeCol">
          <template v-if="p.scheduled_at">
            <span :class="$style.absolute">{{ formatScheduleLabel(p.scheduled_at) }}</span>
            <span v-if="p.state === 'scheduled'" :class="$style.relative">
              {{ formatTimeUntil(p.scheduled_at) }}
            </span>
          </template>
          <span v-else :class="$style.absolute">Concept</span>
        </div>
        <div :class="$style.snippetCol">
          <span :class="$style.snippet">
            <template v-if="p.content.slice(0, 80)">
              {{ p.content.slice(0, 80) + (p.content.length > 80 ? '...' : '') }}
            </template>
            <em v-else>(leeg bericht)</em>
          </span>
          <span v-if="p.cancellation_detail" :class="$style.detail">
            {{ p.cancellation_detail }}
          </span>
          <span v-if="p.last_error && p.state === 'failed'" :class="$style.detail">
            Fout: {{ p.last_error }}
          </span>
        </div>
        <div :class="$style.actions">
          <span v-if="p.state === 'sending'" :class="$style.muted">Wordt nu verzonden...</span>
          <template v-if="p.state === 'scheduled'">
            <button
              type="button"
              :class="$style.btn"
              title="Bewerken (annuleert de planning en laadt de tekst terug in de composer)"
              @click="emit('edit', p)"
            >
              <nldd-icon name="pencil" size="16" />
            </button>
            <button
              type="button"
              :class="$style.btn"
              title="Verzend nu"
              @click="sendNow.mutate(p.id)"
            >
              <nldd-icon name="clock-arrow-counter-clockwise" size="16" />
            </button>
            <button
              type="button"
              :class="[$style.btn, $style.btnDanger]"
              title="Annuleren"
              @click="cancel.mutate(p.id)"
            >
              <nldd-icon name="trash" size="16" />
            </button>
          </template>
        </div>
      </li>
    </ul>
  </div>
</template>

<style module>
.strip {
  border: 1px solid var(--semantics-dividers-color);
  border-radius: var(--primitives-corner-radius-sm);
  background: var(--semantics-buttons-neutral-tinted-background-color);
  padding: var(--primitives-space-8);
  margin-bottom: var(--primitives-space-12);
}

.heading {
  font-size: var(--primitives-font-size-70);
  text-transform: uppercase;
  letter-spacing: 0.04em;
  font-weight: var(--primitives-font-weight-body-bold);
  color: var(--semantics-content-secondary-color);
  margin-bottom: var(--primitives-space-4);
}

.list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: var(--primitives-space-4);
}

.row {
  display: grid;
  grid-template-columns: minmax(140px, auto) 1fr auto;
  align-items: center;
  gap: var(--primitives-space-8);
  padding: var(--primitives-space-4) var(--primitives-space-8);
  border-radius: var(--primitives-corner-radius-xs);
  background: var(--semantics-surfaces-base-background-color);
}

.row[data-state="cancelled"],
.row[data-state="failed"] {
  opacity: 0.65;
}

.timeCol {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.absolute {
  font-size: var(--primitives-font-size-80);
  color: var(--semantics-content-color);
}

.relative {
  font-size: var(--primitives-font-size-70);
  color: var(--semantics-content-secondary-color);
}

.snippet {
  color: var(--semantics-content-color);
}

.detail {
  display: block;
  color: var(--semantics-content-secondary-color);
  margin-top: 2px;
}

.actions {
  display: flex;
  gap: var(--primitives-space-4);
}

.btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  border: 0;
  background: transparent;
  border-radius: var(--primitives-corner-radius-xs);
  cursor: pointer;
  color: var(--semantics-content-secondary-color);
}

.btn:hover:not(:disabled) {
  background: var(--semantics-buttons-neutral-tinted-background-color);
  color: var(--semantics-content-color);
}

.btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.btnDanger:hover:not(:disabled) {
  color: var(--semantics-content-critical-color);
}

.muted {
  font-size: var(--primitives-font-size-70);
  color: var(--semantics-content-secondary-color);
  font-style: italic;
}
</style>
