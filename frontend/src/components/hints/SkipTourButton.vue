<script setup lang="ts">
import { overlayHost } from '../../stores/overlayHost';

defineOptions({ name: 'SkipTourButton' });

const emit = defineEmits<{ skip: [] }>();
</script>

<template>
  <Teleport :to="overlayHost">
    <div :class="$style.dock">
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
  position: fixed;
  bottom: calc(var(--primitives-space-24) + env(safe-area-inset-bottom));
  left: 50%;
  transform: translateX(-50%);
  z-index: 200;
}
</style>
