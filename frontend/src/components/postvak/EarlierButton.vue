<!--
  "Toon eerdere berichten": reveals the channel's already-read history above
  what a Postvak row shows. The history appears above it, so the caret points
  up. A thread block reveals its read replies with a line of its own, in the
  place of the replies it stands for.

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
    appearance="accent-transparent"
    width="full"
    start-icon="chevron-up-small"
    :text="label"
    :disabled="disabled || undefined"
  />
</template>
