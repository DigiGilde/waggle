<script setup lang="ts">
import { overlayHost } from '../../stores/overlayHost';

import { useToast, useToastList } from './useToast';
import Toast from './Toast.vue';

const list = useToastList();
const { removeToast } = useToast();
</script>

<template>
  <!-- Into the open modal, not <body>: most toasts are fired from inside one
       (send, schedule, card actions) and a modal <dialog> is in the top layer,
       above anything <body> can stack. Vue moves the container along when the
       modal closes, so a toast outlives the surface that raised it. -->
  <Teleport :to="overlayHost">
    <div
      v-if="list.length > 0"
      :class="$style.container"
    >
      <Toast
        v-for="t in list"
        :key="t.id"
        :toast="t"
        :on-dismiss="removeToast"
      />
    </div>
  </Teleport>
</template>

<style module>
/* Toast container - bottom-right popover with countdown bar.
 *
 * Stack: container is fixed bottom-right; toasts are newest-first in DOM
 * order so screen-reader announcement order matches visual order.
 */
.container {
  position: fixed;
  bottom: var(--primitives-space-16);
  right: var(--primitives-space-16);
  z-index: 200;
  display: flex;
  flex-direction: column;
  gap: var(--primitives-space-8);
  pointer-events: none;
  max-width: calc(100vw - var(--primitives-space-16) * 2);
}
</style>
