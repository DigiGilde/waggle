<!-- The frame both PDF previews show their document in. -->
<script setup lang="ts">
defineProps<{
  src?: string;
  title: string;
}>();
</script>

<template>
  <iframe
    :src="src"
    :class="$style.frame"
    :title="title"
  />
</template>

<style module>
/* An iframe has no intrinsic height. display:block is load-bearing: as an
   inline element it adds descender space and the body scrolls 7px. */
.frame {
  display: block;
  border: 0;
  width: 100%;
  height: 100%;
  background: var(--semantics-surfaces-tinted-background-color);
}
</style>
