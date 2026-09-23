<!--
  Shared page shell for the overview pages (Concepten, Uitgaande post,
  Notities): a title plus the loading and empty states around a slot of
  rows. What a row looks like is up to the page (CardRow, QueuedRow,
  CardShell).
-->
<script setup lang="ts">
withDefaults(
  defineProps<{
    title: string;
    loading: boolean;
    /** A failed query must not render as the reassuring empty state ("je hebt
     *  niets openstaan"): show an explicit error instead. */
    error?: boolean;
    empty: boolean;
    emptyIcon: string;
    emptyText: string;
  }>(),
  { error: false },
);
</script>

<template>
  <div :class="['page-column', $style.body]">
    <nldd-title :size="3">
      <h1>{{ title }}</h1>
    </nldd-title>

    <nldd-activity-indicator
      v-if="loading"
      show-text
      text="Bezig met laden"
    />

    <nldd-banner
      v-else-if="error"
      variant="critical"
      text="Laden is niet gelukt. Controleer je verbinding en probeer het opnieuw."
    />

    <div
      v-else-if="empty"
      :class="$style.emptyState"
    >
      <nldd-icon
        :name="emptyIcon"
        size="32"
      />
      <p>{{ emptyText }}</p>
    </div>

    <nldd-container
      v-else
      layout="stack"
      gap="8"
    >
      <slot />
    </nldd-container>
  </div>
</template>

<style module>
.body {
  padding-block: var(--primitives-space-8) var(--primitives-space-24);
  display: flex;
  flex-direction: column;
  gap: var(--primitives-space-16);
}

.emptyState {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--primitives-space-12);
  padding: var(--primitives-space-48);
  color: var(--semantics-content-secondary-color);
  text-align: center;
}

.emptyState p {
  margin: 0;
}

</style>
