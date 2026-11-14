<!--
  Bubble-up (snooze) trigger button. Two variants:
    - 'full': wide button with label (in modal Actions section)
    - 'icon': compact icon-only button (in card list header row)
-->
<script setup lang="ts">
import { computed, ref } from 'vue';

import { usePatchCard } from '../../api/hooks';
import { STAGE_ICON } from '../../lib/cardIcons';
import { bubblePresets, formatScheduleLabel } from '../../lib/scheduledTime';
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

// 'confirmed' vs 'cancelled' lets a keyboard caller (CardActions' 'b' key)
// tell "a time was actually set" apart from "the user backed out" - see
// TimePresetPicker's own select/close split, which these mirror.
const emit = defineEmits<{ confirmed: [iso: string | null]; cancelled: [] }>();

// Date.now() intentional: determines whether the bubble time is still in the future
const isBubbled = computed(() =>
  !!(props.card.bubble_up_at && new Date(props.card.bubble_up_at).getTime() > Date.now())
);

function bubbleTo(iso: string) {
  patch.mutate({ id: props.card.id, bubble_up_at: iso });
  showMenu.value = false;
  emit('confirmed', iso);
}

function clearBubble() {
  patch.mutate({ id: props.card.id, bubble_up_at: null });
  showMenu.value = false;
  emit('confirmed', null);
}

function onPopoverClose() {
  showMenu.value = false;
  emit('cancelled');
}

// The trigger button closes the popover itself (TimePresetPicker's own
// outside-click check deliberately excludes the trigger, so it never sees
// this click) - route it through the same cancelled path as every other
// dismissal, or a keyboard caller's confirm callback stays armed forever.
function toggleMenu() {
  const wasOpen = showMenu.value;
  showMenu.value = !wasOpen;
  if (wasOpen) emit('cancelled');
}

const label = computed(() =>
  props.variant === 'full'
    ? (isBubbled.value ? `Bubble up op ${formatScheduleLabel(props.card.bubble_up_at!)}` : 'Bubble up...')
    : null
);

// Empty in the 'full' variant: the visible label already says it, and
// nldd-tooltip suppresses itself (and its aria-describedby) on empty text.
const triggerTooltip = computed(() =>
  props.variant === 'icon'
    ? (isBubbled.value ? `Bubble up op ${formatScheduleLabel(props.card.bubble_up_at!)}` : 'Bubble up...')
    : ''
);

const clearAction = computed(() =>
  isBubbled.value
    ? { label: 'Pop!', onClick: clearBubble }
    : undefined
);

// Seam for the 'b' shortcut (CardRow.vue): opens the popover without a click,
// so useFocusTrap's mount-time snapshot captures whatever already has focus
// (the card row) rather than this button, which is never itself focused.
// Only this path scrolls the trigger into view - a mouse click already has
// it under the cursor. scrollIntoView is synchronous (no smooth-scroll CSS
// here), so by the time TimePresetPicker mounts and reads the trigger's rect
// the scroll has already landed.
function open() {
  triggerRef.value?.scrollIntoView({ block: 'nearest' });
  showMenu.value = true;
}
defineExpose({ open });
</script>

<template>
  <div :class="$style.wrapper">
    <nldd-tooltip
      :text="triggerTooltip"
      :shortcut="shortcut"
    >
      <button
        ref="triggerRef"
        type="button"
        :class="[
          variant === 'full' ? $style.fullBtn : $style.iconBtn,
          variant === 'full' && isBubbled ? $style.fullBtnActive : '',
        ]"
        :tabindex="tabIndex"
        :disabled="patch.isPending.value"
        aria-haspopup="dialog"
        :aria-expanded="showMenu"
        :aria-current="variant === 'full' && isBubbled ? 'true' : undefined"
        :aria-label="variant === 'icon' ? 'Bubble up' : undefined"
        @click.stop="toggleMenu"
      >
        <nldd-icon
          :icon="STAGE_ICON['bubble-up']"
          size="16"
          aria-hidden="true"
        />
        <span v-if="label">{{ label }}</span>
      </button>
    </nldd-tooltip>
    <TimePresetPicker
      v-if="showMenu"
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

/* variant='full' - brede button in Acties-blok. */
.fullBtn {
  display: inline-flex;
  align-items: center;
  gap: var(--primitives-space-8);
  background: var(--semantics-surfaces-base-background-color);
  border: 1px solid var(--semantics-dividers-color);
  color: var(--semantics-content-color);
  padding: var(--primitives-space-8) var(--primitives-space-12);
  border-radius: var(--primitives-corner-radius-sm);
  transition: background var(--primitives-transition-duration-fast) var(--primitives-transition-easing-default), border-color var(--primitives-transition-duration-fast) var(--primitives-transition-easing-default);
}
.fullBtn:hover:not(:disabled) {
  background: var(--semantics-buttons-neutral-tinted-background-color);
}
.fullBtn:disabled { opacity: 0.5; cursor: not-allowed; }

.fullBtnActive {
  background: var(--semantics-links-color);
  color: var(--color-primary-fg);
  --context-content-color: var(--color-primary-fg);
  border-color: var(--semantics-links-color);
}
.fullBtnActive:hover:not(:disabled) { background: var(--semantics-links-color); }

/* variant='icon' - compacte icon-only knop. */
.iconBtn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border: 0;
  background: transparent;
  /* Same tokens nldd-icon-button appearance="neutral-transparent" uses, so this
     hand-rolled sibling keeps matching the swapped buttons beside it. */
  color: var(--semantics-buttons-neutral-transparent-content-color);
  --context-content-color: var(--semantics-buttons-neutral-transparent-content-color);
  border-radius: var(--semantics-controls-xs-corner-radius);
}
.iconBtn:hover:not(:disabled) {
  background: var(--semantics-buttons-neutral-tinted-background-color);
  color: var(--semantics-buttons-neutral-transparent-is-hovered-content-color);
  --context-content-color: var(--semantics-buttons-neutral-transparent-is-hovered-content-color);
}
.iconBtn:disabled { opacity: 0.5; cursor: not-allowed; }

</style>
