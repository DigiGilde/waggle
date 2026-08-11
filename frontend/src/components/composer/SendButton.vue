<!--
  Split-button: primary "Verzend" + chevron-dropdown with "Inplannen...".

  Custom implementation rather than nldd-split-button because NLDD's
  split-button-styling for variant="primary" renders the inner button +
  icon-button as two separately-rounded pills, not as one unified pill.
  Only the neutral-tinted variant has the unified-shell rule. We need
  primary (send is a high-prominence action) so we keep custom styling.

  The chevron is absolute-positioned over the right side of the primary
  button, with transparent background, so disabled-state opacity doesn't
  stack visually.
-->
<script setup lang="ts">
import { ref } from 'vue';

import { shortcutHint } from '../../lib/platform';
import SchedulePopover from '../scheduling/SchedulePopover.vue';

export interface SendButtonProps {
  onSend: () => void;
  onSchedule: (args: {
    iso: string;
    abortOnThreadChange: boolean;
    markCardDoneOnSend: boolean;
  }) => void;
  disabled?: boolean;
  scheduleDisabledReason?: string;
  isSending?: boolean;
  /** Forwarded to SchedulePopover - 'gelezen' for reading-list cards. */
  cardCompletionStyle?: 'voltooid' | 'gelezen';
  /** New-message composer: hide the card-only options in the schedule popover. */
  newMessage?: boolean;
}

const props = defineProps<SendButtonProps>();

const showMenu = ref(false);
const chevronRef = ref<HTMLElement | null>(null);
const sendHint = shortcutHint('Enter');

function onChevronClick() {
  // The chevron stays focusable (aria-disabled, not the disabled attribute) so a
  // screen reader can read its reason; the guard here is what actually blocks it.
  if (props.disabled || props.scheduleDisabledReason) return;
  showMenu.value = !showMenu.value;
}

// Ctrl/Cmd+Shift+Enter in the editor (MessageEditor's `schedule` emit) opens
// the same popover the chevron does, under the same guard.
function openSchedule() {
  if (props.disabled || props.scheduleDisabledReason) return;
  showMenu.value = true;
}
defineExpose({ openSchedule });

function handleSchedule(args: {
  iso: string;
  abortOnThreadChange: boolean;
  markCardDoneOnSend: boolean;
}) {
  props.onSchedule(args);
  showMenu.value = false;
}
</script>

<template>
  <div :class="$style.wrapper">
    <nldd-tooltip :text="sendHint">
      <button
        type="button"
        :class="$style.primary"
        :disabled="disabled"
        @click="onSend"
      >
        <nldd-icon name="paper-plane" size="16" aria-hidden="true" />
        <span>{{ isSending ? 'Verzenden…' : 'Verzend' }}</span>
      </button>
    </nldd-tooltip>
    <nldd-tooltip :text="scheduleDisabledReason ?? ''">
      <button
        ref="chevronRef"
        type="button"
        :class="$style.chevron"
        :aria-disabled="disabled || !!scheduleDisabledReason"
        aria-label="Inplannen voor later"
        aria-haspopup="dialog"
        :aria-expanded="showMenu"
        @click="onChevronClick"
      >
        <nldd-icon name="chevron-down" size="16" aria-hidden="true" />
      </button>
    </nldd-tooltip>
    <SchedulePopover
      v-if="showMenu"
      anchor="below-right"
      :card-completion-style="cardCompletionStyle"
      :new-message="newMessage"
      :trigger-ref="chevronRef"
      @schedule="handleSchedule"
      @close="showMenu = false"
    />
  </div>
</template>

<style module>
.wrapper {
  position: relative;
  display: inline-block;
}

.primary,
.chevron {
  display: inline-flex;
  align-items: center;
  gap: var(--primitives-space-8);
  background: var(--semantics-links-color);
  color: var(--color-primary-fg);
  border: 0;
}

/* Primary takes the full pill width; chevron is overlaid on the right.
   This places the visible "Verzend" right edge at the wrapper right edge,
   mirroring "Bijlage" on the left side of the composer. */
.primary {
  /* One row height for the whole footer: 32px is NLDD's sm, which every other
     control here already uses. Without the font the button inherits 18px/27px
     from the body and renders 43px, which is not on NLDD's scale at all. */
  min-height: 32px;
  padding: 0 calc(var(--primitives-space-12) + 28px) 0 var(--primitives-space-12);
  font: var(--primitives-font-body-sm-regular-flat);
  border-radius: var(--primitives-corner-radius-sm);
}

/* Chevron is overlaid on the right of primary. Background is transparent
   so it inherits primary's appearance underneath - prevents double-opacity
   stacking when both are disabled. */
.chevron {
  position: absolute;
  top: 0;
  bottom: 0;
  right: 0;
  padding: 0 var(--primitives-space-8);
  background: transparent;
  border-radius: 0 var(--primitives-corner-radius-sm) var(--primitives-corner-radius-sm) 0;
  border-left: 1px solid color-mix(in srgb, var(--color-primary-fg) 20%, transparent);
}

.primary:hover:not(:disabled) {
  filter: brightness(0.95);
}
.chevron:hover:not([aria-disabled='true']) {
  background: color-mix(in srgb, var(--color-primary-fg) 10%, transparent);
}

.primary:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
/* Chevron disabled: aria-disabled (not the attribute) keeps it focusable so a
   screen reader can read its reason; transparent bg avoids opacity-stacking on
   primary's fade; the divider stays subtly visible so the split stays legible. */
.chevron[aria-disabled='true'] {
  cursor: not-allowed;
  border-left-color: color-mix(in srgb, var(--color-primary-fg) 12%, transparent);
}
</style>
