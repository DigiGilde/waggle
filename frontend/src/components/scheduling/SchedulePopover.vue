<!--
  Scheduled-send popover. Wraps TimePresetPicker with the work-hours preset
  set plus two opt-in checkboxes:

    - Annuleer als de thread verandert  (abort_on_thread_change)
    - Markeer kaart als voltooid/gelezen na verzenden  (mark_card_done_on_send)

  The completion-label depends on the card's status: reading-list cards say
  "gelezen" (matches the user's "Markeer als gelezen" affordance there);
  inbox cards say "voltooid".
-->
<script setup lang="ts">
import { ref, computed } from 'vue';

import { schedulePresets } from '../../lib/scheduledTime';
import TimePresetPicker from './TimePresetPicker.vue';

export interface SchedulePopoverProps {
  /** Anchor relative to the trigger. Default: below-right (chevron dropdown). */
  anchor?: 'above' | 'below-right';
  /** Determines the wording of the completion-checkbox. */
  cardCompletionStyle?: 'voltooid' | 'gelezen';
  /** Trigger element to exclude from outside-click detection. */
  triggerRef?: HTMLElement | null;
  /** New-message composer: there is no thread and no card, so hide the two
   * card-only options and offer only time selection. */
  newMessage?: boolean;
}

const props = withDefaults(defineProps<SchedulePopoverProps>(), {
  anchor: 'below-right',
  cardCompletionStyle: 'voltooid',
  newMessage: false,
});

const emit = defineEmits<{
  schedule: [args: { iso: string; abortOnThreadChange: boolean; markCardDoneOnSend: boolean }];
  close: [];
}>();

const abortOnChange = ref(false);
const markDoneOnSend = ref(false);

function handleSelect(iso: string) {
  emit('schedule', {
    iso,
    abortOnThreadChange: abortOnChange.value,
    markCardDoneOnSend: markDoneOnSend.value,
  });
}

const completionLabel = computed(() =>
  props.cardCompletionStyle === 'gelezen'
    ? 'Markeer kaart als gelezen na verzenden'
    : 'Markeer kaart als voltooid na verzenden',
);

const completionHint = computed(() =>
  props.cardCompletionStyle === 'gelezen'
    ? 'Net als handmatig op ‘Markeer als gelezen’ klikken'
    : 'Net als handmatig op ‘Voltooi’ klikken; 10s undo-window',
);
</script>

<template>
  <TimePresetPicker
    :presets="schedulePresets()"
    :anchor="anchor"
    submit-label="Klaarzetten"
    pick-custom-label="Zelf kiezen…"
    :trigger-ref="triggerRef"
    @select="handleSelect"
    @close="emit('close')"
  >
    <template
      v-if="!newMessage"
      #extra
    >
      <div :class="$style.options">
        <label :class="$style.optionLabel">
          <input
            type="checkbox"
            :checked="abortOnChange"
            @change="(e) => abortOnChange = (e.target as HTMLInputElement).checked"
          />
          <span>Annuleer als de thread verandert</span>
          <small :class="$style.optionHint">
            Afgebroken berichten zie je terug in &lsquo;Wacht op verzending&rsquo;
          </small>
        </label>
        <label :class="$style.optionLabel">
          <input
            type="checkbox"
            :checked="markDoneOnSend"
            @change="(e) => markDoneOnSend = (e.target as HTMLInputElement).checked"
          />
          <span>{{ completionLabel }}</span>
          <small :class="$style.optionHint">{{ completionHint }}</small>
        </label>
      </div>
    </template>
  </TimePresetPicker>
</template>

<style module>
.options {
  display: flex;
  flex-direction: column;
  gap: var(--primitives-space-8);
}

.optionLabel {
  /* Grid rather than flex: the checkbox centres against the label row, and the
     hint sits under the label instead of under the checkbox. This used to be
     flex-start plus margin-top: 3px on the input - a number tuned to a 14px
     label, which stopped lining up when the popover moved to 16px. */
  display: grid;
  grid-template-columns: auto 1fr;
  align-items: center;
  column-gap: var(--primitives-space-8);
  cursor: pointer;
  padding: 0;
}

.optionLabel input {
  margin: 0;
}

.optionHint {
  /* Second row, second column: under the label, not under the checkbox. */
  grid-column: 2;
  display: block;
  font-size: var(--primitives-font-size-70);
  color: var(--semantics-content-secondary-color);
  margin-top: 2px;
}
</style>
