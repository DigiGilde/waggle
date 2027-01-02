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
import { isPhone } from '../../stores/menuPanel';

defineProps<{
  /** Heading text, e.g. "Antwoord" or "Notitie". */
  label: string;
}>();
</script>

<template>
  <div>
    <!-- On a phone a line starts the next row, so there is none inside one. -->
    <nldd-divider v-if="!isPhone" />
    <nldd-container
      gap="8"
      padding-top="12"
      sm-padding-top="4"
    >
      <h2 :class="$style.heading">{{ label }}</h2>
      <div :class="$style.content">
        <slot />
      </div>
    </nldd-container>
  </div>
</template>

<style module>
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
