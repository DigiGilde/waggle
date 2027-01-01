<!--
  Bubble-up (snooze) trigger button. Two variants:
    - 'full': wide button with label (in modal Actions section)
    - 'icon': compact icon-only button (in card list header row)
-->
<script setup lang="ts">
import { computed, ref, watch } from 'vue';

import { usePatchCard } from '../../api/hooks';
import { STAGE_ICON } from '../../lib/cardIcons';
import { leaveNieuwFields } from '../../lib/nogTeDoenSections';
import { bubblePresets, formatScheduleLabel, type CustomMoment } from '../../lib/scheduledTime';
import TimePresetPicker from '../scheduling/TimePresetPicker.vue';
import type { Card } from '../../types/api';

const props = withDefaults(defineProps<{
  card: Card;
  // 'full' = wide button with label (in modal). 'icon' = compact icon-only
  // button (in reading-list row or where space is limited).
  variant?: 'full' | 'icon';
  // -1 keeps the trigger button out of the Tab order. Used in card lists
  // where Tab is reserved for cross-section navigation.
  tabIndex?: number;
  shortcut?: string;
}>(), {
  variant: 'full',
  tabIndex: undefined,
  shortcut: '',
});

const patch = usePatchCard();
const showMenu = ref(false);
const triggerRef = ref<HTMLElement | null>(null);

const moment = ref<CustomMoment>();
// The card window keeps this button while it steps to the next card.
watch(() => props.card.id, () => { moment.value = undefined; });

// 'confirmed' vs 'cancelled' lets a keyboard caller (CardActions' 'b' key)
// tell "a time was actually set" apart from "the user backed out" - see
// TimePresetPicker's own select/close split, which these mirror.
const emit = defineEmits<{ confirmed: [iso: string | null]; cancelled: [] }>();

// Date.now() intentional: determines whether the bubble time is still in the future
const isBubbled = computed(() =>
  !!(props.card.bubble_up_at && new Date(props.card.bubble_up_at).getTime() > Date.now())
);

function bubbleTo(iso: string) {
  patch.mutate({ id: props.card.id, bubble_up_at: iso, ...leaveNieuwFields(props.card) });
  showMenu.value = false;
  emit('confirmed', iso);
}

function clearBubble() {
  patch.mutate({ id: props.card.id, bubble_up_at: null, ...leaveNieuwFields(props.card) });
  showMenu.value = false;
  emit('confirmed', null);
}

function onPopoverClose() {
  showMenu.value = false;
  emit('cancelled');
}

// The trigger button closes the popover itself (TimePresetPicker holds back its
// own close for this click) - route it through the same cancelled path as every other
// dismissal, or a keyboard caller's confirm callback stays armed forever.
function toggleMenu() {
  const wasOpen = showMenu.value;
  showMenu.value = !wasOpen;
  if (wasOpen) emit('cancelled');
}

// Also the icon variant's accessible-label, which nldd-icon-button shows as its
// tooltip: a tooltip around the host cannot describe the button in its shadow.
const label = computed(() =>
  isBubbled.value ? `Bubble up op ${formatScheduleLabel(props.card.bubble_up_at!)}` : 'Bubble up...'
);

const clearAction = computed(() =>
  isBubbled.value
    ? { label: 'Pop!', onClick: clearBubble }
    : undefined
);

// Seam for the 'b' shortcut (CardRow.vue): opens the popover without a click,
// so focus goes back to whatever has it now (the card row) rather than to this
// button, which is never itself focused.
// Only this path scrolls the trigger into view - a mouse click already has
// it under the cursor.
function open() {
  triggerRef.value?.scrollIntoView({ block: 'nearest' });
  showMenu.value = true;
}
defineExpose({ open });
</script>

<template>
  <div :class="$style.wrapper">
    <nldd-icon-button
      v-if="variant === 'icon'"
      ref="triggerRef"
      size="xs"
      appearance="neutral-transparent"
      :icon="STAGE_ICON['bubble-up']"
      :accessible-label="label"
      :shortcut="shortcut"
      popup-type="dialog"
      :expanded="showMenu || undefined"
      :disabled="patch.isPending.value || undefined"
      :no-tab="tabIndex === -1 || undefined"
      @click.stop="toggleMenu"
    />
    <!-- nldd-button would print its shortcut after the label; the toggles beside
         it show theirs in a tooltip and carry it in their name, so this does too. -->
    <nldd-tooltip
      v-else
      :shortcut="shortcut"
    >
      <nldd-button
        ref="triggerRef"
        :appearance="isBubbled ? 'accent-filled' : 'neutral-base'"
        :start-icon="STAGE_ICON['bubble-up']"
        :text="label"
        :accessible-label="shortcut ? `${label} ${shortcut}` : undefined"
        popup-type="dialog"
        :expanded="showMenu || undefined"
        :disabled="patch.isPending.value || undefined"
        :no-tab="tabIndex === -1 || undefined"
        @click.stop="toggleMenu"
      />
    </nldd-tooltip>
    <TimePresetPicker
      v-if="showMenu"
      v-model:moment="moment"
      :presets="bubblePresets()"
      :anchor="variant === 'icon' ? 'below-right' : 'above'"
      submit-label="Plannen"
      :clear-action="clearAction"
      :trigger-ref="triggerRef"
      @select="bubbleTo"
      @close="onPopoverClose"
    />
  </div>
</template>

<style module>
.wrapper {
  position: relative;
  display: inline-flex;
}
</style>
