<!--
  Split-button: primary "Verzend" + a chevron opening one panel with the
  destination, the scheduling presets and the send-time options.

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
import { computed, ref } from 'vue';

import type { ChannelTarget } from '../../lib/channelLabel';
import { shortcutFor } from '../../lib/shortcuts';
import type { OutgoingDestination } from '../../types/api';
import { SCHEDULE_ONLY, type ReplyScheduleOptions } from './replyTarget';
import type { CustomMoment } from '../../lib/scheduledTime';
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
  /** Which options the panel may draw. The default is the new-message case:
   *  nothing but the presets. */
  options?: ReplyScheduleOptions;
  /** Where the message lands. Owned by the parent so it resets per compose. */
  destination?: OutgoingDestination;
  /** The card's channel/dm/group target; null disables the channel option. */
  channelTarget?: ChannelTarget | null;
  /** Complete the card after sending. Owned by the parent, like `destination`:
   * it applies to the primary button too, not only to a scheduled send. */
  markDoneOnSend?: boolean;
}

const props = withDefaults(defineProps<SendButtonProps>(), {
  destination: 'thread',
  markDoneOnSend: false,
  options: () => SCHEDULE_ONLY,
});

const emit = defineEmits<{
  'update:destination': [destination: OutgoingDestination];
  'update:markDoneOnSend': [markDoneOnSend: boolean];
}>();

const showMenu = ref(false);
const moment = ref<CustomMoment>();
// Per message, and on unless the user unticks it: sending past a new answer is
// the mistake they cannot see coming. The parent resets it, so a failed
// schedule keeps the choice.
const holdBack = defineModel<boolean>('holdBack', { default: true });
const chevronRef = ref<HTMLElement | null>(null);

function onChevronClick() {
  // The chevron stays focusable (aria-disabled, not the disabled attribute) so a
  // screen reader can read its reason; the guard here is what actually blocks it.
  if (props.disabled || props.scheduleDisabledReason) return;
  showMenu.value = !showMenu.value;
}

// Ctrl/Cmd+Shift+Enter in the editor (MessageEditor's `schedule` emit) opens the
// panel directly, under the same guard.
function openSchedule() {
  if (props.disabled || props.scheduleDisabledReason) return;
  showMenu.value = true;
}
defineExpose({ openSchedule });

function handleSend() {
  showMenu.value = false;
  moment.value = undefined;
  props.onSend();
}

function handleSchedule(args: {
  iso: string;
  abortOnThreadChange: boolean;
  markCardDoneOnSend: boolean;
}) {
  props.onSchedule(args);
  showMenu.value = false;
}

const primaryLabel = computed(() => {
  if (props.isSending) return 'Verzenden…';
  return props.options.destination && props.destination === 'channel'
    ? 'Verzend in kanaal'
    : 'Verzend';
});
</script>

<template>
  <div :class="$style.wrapper">
    <nldd-tooltip :shortcut="shortcutFor('editor.send')">
      <button
        type="button"
        :class="$style.primary"
        :disabled="disabled"
        @click="handleSend"
      >
        <nldd-icon
          icon="paper-plane"
          size="16"
          aria-hidden="true"
        />
        <span>{{ primaryLabel }}</span>
      </button>
    </nldd-tooltip>
    <nldd-tooltip
      :text="scheduleDisabledReason ?? ''"
      :shortcut="disabled || scheduleDisabledReason ? '' : shortcutFor('editor.schedule')"
    >
      <button
        ref="chevronRef"
        type="button"
        :class="$style.chevron"
        :aria-disabled="disabled || !!scheduleDisabledReason"
        :aria-label="options.destination ? 'Bestemming en planning' : 'Inplannen voor later'"
        aria-haspopup="dialog"
        :aria-expanded="showMenu"
        @click="onChevronClick"
      >
        <nldd-icon
          icon="chevron-down"
          size="16"
          aria-hidden="true"
        />
      </button>
    </nldd-tooltip>
    <SchedulePopover
      v-if="showMenu"
      v-model:moment="moment"
      v-model:hold-back="holdBack"
      anchor="below-right"
      :options="options"
      :destination="destination"
      :channel-target="channelTarget ?? null"
      :mark-done-on-send="markDoneOnSend"
      :trigger-ref="chevronRef"
      @schedule="handleSchedule"
      @update:destination="(d) => emit('update:destination', d)"
      @update:mark-done-on-send="(v) => emit('update:markDoneOnSend', v)"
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
  --context-content-color: var(--color-primary-fg);
  border: 0;
}

/* Primary takes the full pill width; chevron is overlaid on the right.
   This places the visible "Verzend" right edge at the wrapper right edge,
   mirroring "Bijlage" on the left side of the composer. */
.primary {
  /* One row height for the whole footer: NLDD's sm, which every other control
     here already uses. Without the font the button inherits 18px/27px from the
     body and renders 43px, which is not on NLDD's scale at all. */
  min-height: var(--semantics-controls-sm-min-size);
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
