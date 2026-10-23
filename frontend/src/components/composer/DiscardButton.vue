<!--
  Throw a concept away. Labelled in the new-message modal (there is room for a
  word beside the send button), icon-only in the compact reply bar and in a list
  row. NLDD's `text` doubles as the aria-label and the tooltip on the icon-button,
  so an icon-only button still announces itself.

  critical-transparent, not destructive: a filled red button would compete for
  attention with Verstuur, on behalf of the least-wanted action on screen.
-->
<script setup lang="ts">
withDefaults(
  defineProps<{
    /** Show the label beside the icon. The modal footer does; compact bars do not. */
    labelled?: boolean;
    disabled?: boolean;
    /** Overrides the accessible name where the context needs spelling out. */
    label?: string;
  }>(),
  { labelled: false, disabled: false, label: 'Weggooien' },
);

const emit = defineEmits<{ discard: [] }>();
</script>

<template>
  <nldd-button
    v-if="labelled"
    appearance="critical-transparent"
    size="sm"
    start-icon="trash"
    :text="label"
    :disabled="disabled || undefined"
    @click="emit('discard')"
  />
  <nldd-icon-button
    v-else
    appearance="critical-transparent"
    size="sm"
    icon="trash"
    :text="label"
    :disabled="disabled || undefined"
    @click="emit('discard')"
  />
</template>
