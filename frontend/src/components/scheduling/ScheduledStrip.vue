<!--
  Strip rendered above the composer in CardView modal. Shows scheduled +
  cancelled + failed posts for THIS card, with inline actions per row.

  Hidden when no scheduled posts exist (no visual noise). Not a dialog itself -
  it renders inline inside the CardView modal, so no focus-trap here.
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

export interface ScheduledStripProps {
  cardId: string;
}

const props = defineProps<ScheduledStripProps>();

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
  <div
    v-if="items.length > 0"
    :class="$style.strip"
    data-testid="scheduled-strip"
  >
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
            <span
              v-if="p.state === 'scheduled'"
              :class="$style.relative"
            >
              {{ formatTimeUntil(p.scheduled_at) }}
            </span>
          </template>
          <span
            v-else
            :class="$style.absolute"
          >Concept</span>
        </div>
        <div :class="$style.snippetCol">
          <span :class="$style.snippet">
            <template v-if="p.content.slice(0, 80)">
              {{ p.content.slice(0, 80) + (p.content.length > 80 ? '...' : '') }}
            </template>
            <em v-else>(leeg bericht)</em>
          </span>
          <span
            v-if="p.cancellation_detail"
            :class="$style.detail"
          >
            {{ p.cancellation_detail }}
          </span>
          <span
            v-if="p.last_error && p.state === 'failed'"
            :class="$style.detail"
          >
            Fout: {{ p.last_error }}
          </span>
        </div>
        <div :class="$style.actions">
          <span
            v-if="p.state === 'sending'"
            :class="$style.muted"
          >Wordt nu verzonden...</span>
          <template v-if="p.state === 'scheduled'">
            <nldd-icon-button
              size="sm"
              appearance="neutral-transparent"
              icon="pencil"
              accessible-label="Bewerken (annuleert de planning en laadt de tekst terug in de composer)"
              @click="emit('edit', p)"
            />
            <nldd-icon-button
              size="sm"
              appearance="neutral-transparent"
              icon="media-forward-end"
              accessible-label="Verzend nu"
              @click="sendNow.mutate(p.id)"
            />
            <nldd-icon-button
              :class="$style.danger"
              size="sm"
              appearance="neutral-transparent"
              icon="trash"
              accessible-label="Annuleren"
              @click="cancel.mutate(p.id)"
            />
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

/* :host is inline-block, so it builds a line box around the 32px control and the
   button renders 1px taller than it is. Same reason as in CardRow. */
.actions > nldd-icon-button {
  display: flex;
}

/* A document rule cannot reach the shadow root, so the red-on-hover comes from
   the component's own token. Resting stays neutral, as it is today. */
.danger:hover {
  --semantics-buttons-neutral-transparent-is-hovered-content-color: var(--semantics-content-critical-color);
}

.muted {
  font-size: var(--primitives-font-size-70);
  color: var(--semantics-content-secondary-color);
  font-style: italic;
}
</style>
