<!--
  Shared treatment for the user's own content under a context message: a
  divider, a plain-text heading ("Antwoord" / "Notitie") and the content
  itself in a tinted box. Used by the overview rows (ConceptBerichten,
  QueuedRow, CardRow's note block) so the three pages read as one family.

  The heading is a real <h2>: every page that renders this block has the
  page title as its only <h1>, so the block slots in directly below it.
  Keep it out of button-role ancestors - those flatten descendants and a
  screen reader would never see the heading.
-->
<script setup lang="ts">
defineProps<{
  /** Heading text, e.g. "Antwoord" or "Notitie". */
  label: string;
}>();
</script>

<template>
  <div :class="$style.block">
    <h2 :class="$style.heading">{{ label }}</h2>
    <div :class="$style.content">
      <slot />
    </div>
  </div>
</template>

<style module>
/* Separation from the message body comes from the divider + padding; no
   margins, the parents are flex-gap columns. */
.block {
  display: flex;
  flex-direction: column;
  gap: var(--primitives-space-8);
  border-top: 1px solid var(--semantics-dividers-color);
  padding-top: var(--primitives-space-12);
}

.heading {
  margin: 0;
  font-size: inherit;
  font-weight: var(--primitives-font-weight-body-bold);
  line-height: var(--primitives-line-height-snug);
  color: var(--semantics-content-color);
}

.content {
  padding: var(--primitives-space-8) var(--primitives-space-12);
  background: var(--semantics-surfaces-tinted-background-color);
  border-radius: var(--primitives-corner-radius-xs);
  line-height: var(--primitives-line-height-snug);
  color: var(--semantics-content-color);
  overflow-wrap: anywhere;
}
</style>
