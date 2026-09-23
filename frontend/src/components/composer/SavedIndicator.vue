<!--
  Save-error badge - rendered only when an auto-save fails. The absence of
  the badge during normal operation is itself the confirmation that the save
  succeeded; we deliberately don't show a transient "Opgeslagen" flash.
-->
<script setup lang="ts">
export interface SavedIndicatorProps {
  /** Error message from the last failed save. null = no problem. */
  error: string | null;
}

defineProps<SavedIndicatorProps>();
</script>

<template>
  <span
    v-if="error"
    :class="$style.error"
    role="alert"
  >
    Opslaan mislukt: {{ error }}
  </span>
</template>

<style module>
.error {
  position: absolute;
  left: 50%;
  bottom: var(--primitives-space-8);
  transform: translateX(-50%);
  font-size: var(--primitives-font-size-70);
  color: var(--semantics-categories-critical-tinted-content-color);
  background: var(--semantics-categories-critical-tinted-background-color);
  padding: 1px 8px;
  border-radius: var(--primitives-corner-radius-xs);
  font-weight: var(--primitives-font-weight-body-medium);
  pointer-events: auto;
  z-index: 2;
  max-width: calc(100% - var(--primitives-space-16) * 2);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
