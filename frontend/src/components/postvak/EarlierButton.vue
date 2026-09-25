<!--
  "Toon eerdere ...": the one control that reveals already-read history above
  what a Postvak row shows, for the channel and for a thread block alike. The
  history appears above it, so the caret points up.

  No `loading` while fetching: NLDD's hides the text behind a spinner, and the
  label says it better ("Eerdere berichten laden..."). A second click is
  refused by the caller instead, which keeps the button in the tab order.
-->
<script setup lang="ts">
defineProps<{
  label: string;
  disabled?: boolean;
}>();
</script>

<template>
  <nldd-button
    variant="accent-transparent"
    width="full"
    start-icon="chevron-up-small"
    :text="label"
    :disabled="disabled || undefined"
  />
</template>
