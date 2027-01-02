<!--
  Shared page shell for the overview pages (Concepten, Uitgaande post,
  Notities): a title plus the loading and empty states around a slot of
  rows. What a row looks like is up to the page (CardRow, QueuedRow,
  CardShell).
-->
<script setup lang="ts">
withDefaults(
  defineProps<{
    /** Left out where the page has one of its own. */
    title?: string;
    loading: boolean;
    /** A failed query must not render as the reassuring empty state ("je hebt
     *  niets openstaan"): show an explicit error instead. */
    error?: boolean;
    empty: boolean;
    emptyIcon: string;
    emptyText: string;
    cardsOpenOnEnter?: boolean;
  }>(),
  { error: false, cardsOpenOnEnter: false },
);
</script>

<template>
  <nldd-container
    class="page-column"
    layout="stack"
    gap="16"
    :padding-top="title ? '8' : '16'"
    padding-bottom="24"
  >
    <nldd-title
      v-if="title"
      size="display-3"
    >
      <h1 id="page-title">{{ title }}</h1>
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

    <nldd-inline-dialog
      v-else-if="empty"
      icon-color="secondary"
      :icon="emptyIcon"
      :text="emptyText"
    />

    <nldd-container
      v-else
      layout="stack"
      gap="8"
      :role="cardsOpenOnEnter ? 'region' : undefined"
      :aria-label="cardsOpenOnEnter ? title : undefined"
      :aria-describedby="cardsOpenOnEnter ? 'card-open-hint' : undefined"
    >
      <slot />
    </nldd-container>
  </nldd-container>
</template>
