<!--
  "Toon eerdere ...": the one control that reveals already-read history above
  what a Postvak row shows, for the channel and for a thread block alike. The
  history appears above it, so the caret points up.

  `loading` rather than `disabled` while fetching: NLDD blocks activation and
  sets aria-busy without taking the button out of the tab order, which would
  throw a keyboard user's focus back to the top of the page mid-fetch.
-->
<script setup lang="ts">
defineProps<{
  label: string;
  busy?: boolean;
}>();
</script>

<template>
  <nldd-button
    variant="accent-transparent"
    width="full"
    start-icon="chevron-up-small"
    :text="label"
    :loading="busy || undefined"
  />
</template>
