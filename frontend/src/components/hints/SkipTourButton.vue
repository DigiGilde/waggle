<!-- The last thing on its page: it sticks to the bottom from there. -->
<script setup lang="ts">
import { overlayHost } from '../../stores/overlayHost';

defineOptions({ name: 'SkipTourButton' });

const emit = defineEmits<{ skip: [] }>();
</script>

<template>
  <Teleport
    :to="overlayHost"
    :disabled="overlayHost === 'body'"
  >
    <div :class="[$style.dock, overlayHost === 'body' ? $style.onPage : $style.onModal]">
      <nldd-button
        appearance="neutral-tinted"
        text="Rondleiding overslaan"
        @click="emit('skip')"
      />
    </div>
  </Teleport>
</template>

<style module>
/* Above the card modal's own content: steps 5-8 run inside it, and that is exactly
   where you must still be able to get out. */
.dock {
  bottom: calc(var(--primitives-space-24) + env(safe-area-inset-bottom));
  z-index: 200;
}

/* In the middle of the page, not of the window: beside the panels a callout,
   which lies on top, would cover it there. */
.onPage {
  position: sticky;
  bottom: calc(var(--primitives-space-24) + max(env(safe-area-inset-bottom), var(--context-inset-bottom, 0px)));
  width: fit-content;
  margin-inline: auto;
}

.onModal {
  position: fixed;
  left: 50%;
  transform: translateX(-50%);
}
</style>
