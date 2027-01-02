<script setup lang="ts">
defineProps<{
  /** Visual lift while the card is the drag-source. Optional. */
  isDragging?: boolean;
}>();
</script>

<template>
  <nldd-card :class="[$style.shell, isDragging ? $style.dragging : '']">
    <nldd-container
      gap="8"
      padding-top="16"
      padding-inline="20"
      padding-bottom="20"
      sm-padding-inline="8"
      sm-padding-bottom="16"
    >
      <slot />
    </nldd-container>
  </nldd-card>
</template>

<style module>
/* Visual identity for clickable list-cards used in Focus + Leeslijst.
 * NLDD-card's shadow DOM renders an inner <article class="card"> with its
 * own background, radius and border. A border on the host as well produced a
 * visible "card-in-card" rim, so the host only carries the lift shadows,
 * rounded with the same surface radius so they hug the inner card. */
.shell {
  /* At rest NLDD draws no shadow - the card is carried by its border. */
  display: block;
  cursor: pointer;
  border-radius: var(--semantics-surfaces-corner-radius);
}

.shell:hover {
  box-shadow: var(--primitives-box-shadows-level-3);
}

.shell:focus-visible {
  /* Replaces BOTH halves of the global :focus-visible rule, or its outline
     and halo draw a second ring around this one. */
  outline: none;
  box-shadow:
    0 0 0 2px var(--semantics-links-color),
    var(--primitives-box-shadows-level-2);
}

.dragging {
  box-shadow: var(--semantics-overlays-box-shadow);
}

/* On a phone a message is a row: no frame, and a line before the next one
   (the list draws it). It hangs 8px outside the text, which then starts at
   NLDD's page margin and still leaves room for the focus ring. */
@media (max-width: 640px) {
  .shell {
    --_card-highlight-border-width: 0;
    width: auto;
    margin-inline: calc(-1 * var(--primitives-space-8));
  }

  /* Above the line of the next row, or that cuts into the ring. */
  .shell:focus-visible {
    z-index: 1;
  }

  .shell:hover:not(:focus-visible) {
    box-shadow: none;
  }
}
</style>
