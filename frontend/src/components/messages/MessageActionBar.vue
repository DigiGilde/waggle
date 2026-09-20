<!--
  The floating per-message action bar: the pattern Slack, Mattermost and GitHub
  all use. It overlays the top-right corner of one message and offers the
  actions that message supports.

  Two contracts for a caller:
  - the element it sits in needs `position: relative`, because the bar is
    absolutely positioned and must not take part in layout. Overlaying is the
    point: a bar that occupied space would push the next message away as the
    pointer travelled towards it.
  - hover reveals it, hover does not gate it. The bar is always in the DOM, in
    the accessibility tree and in the tab order; only its opacity changes. On a
    coarse pointer, where there is no hover, it never hides.

  It knows nothing about cards, channels or the Postvak: it emits what was
  pressed and the caller decides what that means.
-->
<script setup lang="ts">
import { ref, shallowRef } from 'vue';

import EmojiPicker from '../composer/EmojiPicker.vue';

const props = defineProps<{
  /** What this bar acts on; it names the buttons for screen readers. Author
   *  alone repeats across a run of messages from one person, so the caller
   *  should fold in something per-message too (e.g. the timestamp). */
  subject: string;
  /** The caller's own panel for this message is open, so the bar stays out. */
  active?: boolean;
  /** The reply composer for this message is open: "Antwoord" toggles it. */
  replyOpen?: boolean;
}>();

const emit = defineEmits<{ react: [emoji: string]; reply: [] }>();

const pickerOpen = ref(false);
const replyButton = shallowRef<HTMLElement | null>(null);
const reactButton = shallowRef<HTMLElement | null>(null);

/** Closing hands focus back to the button that opened the picker: without it a
 *  keyboard user lands on <body>, outside the bar it came from. */
function closePicker(): void {
  pickerOpen.value = false;
  reactButton.value?.focus();
}

function pick(e: { name: string }): void {
  closePicker();
  // The Mattermost emoji name (`+1`), not the character - that is what every
  // reaction API in this app takes.
  emit('react', e.name);
}

defineExpose({ focusReply: () => replyButton.value?.focus() });
</script>

<template>
  <div
    class="wg-message-actions"
    :data-open="pickerOpen || props.active || undefined"
  >
    <nldd-icon-button
      ref="reactButton"
      size="sm"
      variant="neutral-base"
      icon="face-smiling-badge-plus"
      :accessible-label="`Reageer met een emoji op het bericht van ${subject}`"
      :aria-expanded="pickerOpen"
      data-testid="message-action-react"
      @click="pickerOpen = !pickerOpen"
    />
    <nldd-button
      ref="replyButton"
      size="sm"
      variant="neutral-base"
      start-icon="arrow-u-turn-backward"
      text="Antwoord"
      :expanded="replyOpen || undefined"
      :accessible-label="`Antwoord op het bericht van ${subject}`"
      data-testid="message-action-reply"
      @click="emit('reply')"
    />
    <!-- Controls only this caller has: it brings the whole button, so the bar
         stays free of what the action means. -->
    <slot name="extra" />
    <div
      v-if="pickerOpen"
      :class="$style.picker"
    >
      <EmojiPicker
        @select="pick"
        @close="closePicker"
      />
    </div>
  </div>
</template>

<style module>
.picker {
  position: absolute;
  top: 100%;
  right: 0;
  z-index: 20;
}

/* The picker's own root is absolute, for a consumer that anchors it itself
   (ReactionBar does). Left alone this wrapper measures 0x0. */
.picker > div {
  position: static;
}
</style>

<style>
/* Global on purpose: the reveal has to react to a hover on the *caller's*
   message element, which a scoped module class cannot be selected against. */
/* No frame of its own: an NLDD button draws one (an inset 1px ring at radius
   6px), so a bordered wrapper at radius 4px rendered a second outline 2px
   outside the first. This only positions and spaces them. */
.wg-message-actions {
  position: absolute;
  top: 0;
  right: 0;
  display: flex;
  align-items: center;
  gap: var(--primitives-space-4);
  /* Opacity, never display or visibility: those would take the buttons out of
     the accessibility tree and out of the tab order. */
  opacity: 0;
  pointer-events: none;
  transition: opacity 120ms ease;
}

*:hover > .wg-message-actions,
*:focus-within > .wg-message-actions,
.wg-message-actions[data-open] {
  opacity: 1;
  pointer-events: auto;
}

/* No hover to reveal it with, so it is simply always there. */
@media (pointer: coarse) {
  .wg-message-actions {
    opacity: 1;
    pointer-events: auto;
  }
}

@media (prefers-reduced-motion: reduce) {
  .wg-message-actions {
    transition: none;
  }
}
</style>
