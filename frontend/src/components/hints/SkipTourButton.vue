<!-- The last thing on its page: it sticks to the bottom from there. -->
<script setup lang="ts">
defineOptions({ name: 'SkipTourButton' });

const emit = defineEmits<{ skip: [] }>();
</script>

<template>
  <div :class="$style.dock">
    <nldd-button
      appearance="neutral-tinted"
      text="Rondleiding overslaan"
      @click="emit('skip')"
    />
  </div>
</template>

<style module>
/* In the middle of the page, not of the window: beside the panels a callout,
   which lies on top, would cover it there. */
.dock {
  position: sticky;
  bottom: calc(var(--primitives-space-24) + env(safe-area-inset-bottom));
  z-index: 200;
  width: fit-content;
  margin-inline: auto;
}
</style>
