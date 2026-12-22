<!--
  Notes editor: the shared composer editor with a 500 ms debounced auto-save.
  `notes-marks` is on - nothing sends this text to Mattermost - and there is no
  attachment handler.
-->
<script setup lang="ts">
import { onUnmounted, ref, watch } from 'vue';

import { COMPOSER_WORKSPACE_ROWS } from '../composer/composerCommands';
import MessageEditor from '../composer/MessageEditor.vue';

const props = defineProps<{
  value: string;
  /** Identifies which card a save belongs to. Read from this component's own
   * (frozen-once-unmounted) prop rather than a live parent read, so a save
   * still in flight when the card changes lands on the card it was typed
   * for - see CardDetailsModal's :key="card.id" on this component. */
  cardId: string;
  onSave: (cardId: string, markdown: string) => void;
  /** Error message from the last failed save. null/undefined = no problem. */
  error?: string | null;
}>();

const DEBOUNCE_MS = 500;

const draft = ref(props.value);
let lastSaved = props.value;
/** Saves whose text has not come back through `value` yet, oldest first. */
const unconfirmed: string[] = [];
let pending: ReturnType<typeof setTimeout> | null = null;

function cancelPending(): void {
  if (pending === null) return;
  clearTimeout(pending);
  pending = null;
}

function save(md: string): void {
  cancelPending();
  lastSaved = md;
  unconfirmed.push(md);
  props.onSave(props.cardId, md);
}

function handleChange(md: string): void {
  draft.value = md;
  cancelPending();
  if (md === lastSaved) return;
  pending = setTimeout(() => save(md), DEBOUNCE_MS);
}

/** Ctrl/Cmd+Enter: save now rather than waiting out the debounce. */
function flush(): void {
  if (pending === null) return;
  save(draft.value);
}

watch(
  () => props.value,
  (next) => {
    // The answer to our own save, which may be older than what is typed since.
    const echo = unconfirmed.indexOf(next);
    if (echo !== -1) {
      unconfirmed.splice(0, echo + 1);
      return;
    }
    // Text not stored yet wins over a change from elsewhere: its save follows.
    if (pending !== null || unconfirmed.length > 0) return;
    draft.value = next;
    lastSaved = next;
  },
);

onUnmounted(() => {
  // The debounce timer dies with this instance (CardDetailsModal stepping to
  // another card within the 500ms window) - flush rather than lose the text.
  if (pending !== null) save(draft.value);
});
</script>

<template>
  <div :class="$style.wrapper">
    <MessageEditor
      :value="draft"
      placeholder="Eigen notities, todo's, context…"
      accessible-label="Notities"
      :notes-marks="true"
      :rows="COMPOSER_WORKSPACE_ROWS"
      @change="handleChange"
      @submit="flush"
    />
    <div
      v-if="error"
      :class="$style.error"
      role="alert"
    >
      Opslaan mislukt: {{ error }}
    </div>
  </div>
</template>

<style module>
.wrapper {
  position: relative;
}

.error {
  position: absolute;
  left: 50%;
  transform: translateX(-50%);
  bottom: var(--primitives-space-8);
  color: var(--semantics-categories-critical-tinted-content-color);
  background: var(--semantics-categories-critical-tinted-background-color);
  padding: 1px 8px;
  border-radius: var(--primitives-corner-radius-xs);
  font-weight: var(--primitives-font-weight-body-medium);
  max-width: calc(100% - var(--primitives-space-16) * 2);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
