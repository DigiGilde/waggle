<script setup lang="ts">
defineProps<{
  /** Visual lift while the card is the drag-source. Optional. */
  isDragging?: boolean;
}>();
</script>

<template>
  <nldd-card :class="[$style.shell, isDragging ? $style.dragging : '']">
    <div :class="$style.body">
      <slot />
    </div>
  </nldd-card>
</template>

<style module>
/* Visual identity for clickable list-cards used in Focus + Leeslijst.
 * NLDD-card's shadow DOM renders an inner <article class="card"> with its
 * own background+radius+shadow tokens. Putting our border/shadow on the
 * host as well produced a visible "card-in-card" rim. The fix: drive the
 * visual frame entirely through NLDD's --components-card-* tokens (which
 * style the inner element), and keep the host minimal (cursor + interaction
 * states + focus-target). Padding lives on the slotted .body wrapper so it
 * sits INSIDE the inner card, not between host and inner. */
.shell {
  /* NLDD's default --components-card-box-shadow is a subtle level-2 drop-
   * shadow that lets cards "float" against the background. We keep that
   * default for visual rest; only override corner-radius (NLDD default is
   * none). The single shadow source comes from NLDD's inner .card via the
   * token, so no card-in-card rim. */
  --components-card-corner-radius: var(--primitives-corner-radius-md);

  display: block;
  cursor: pointer;
  border-radius: var(--components-card-corner-radius);
}

.shell:hover {
  /* Lift the card on hover via a slightly stronger shadow. */
  --components-card-box-shadow: var(--primitives-box-shadows-level-3);
}

.shell:focus-visible {
  /* The ring is drawn through the card's own shadow token below. Clear BOTH
     halves of the global :focus-visible rule - leaving its box-shadow paints an
     opaque band of page background over the neighbouring card's drop shadow. */
  outline: none;
  box-shadow: none;
  --components-card-box-shadow:
    0 0 0 2px var(--semantics-links-color),
    var(--primitives-box-shadows-level-2);
}

.dragging {
  --components-card-box-shadow: var(--semantics-overlays-box-shadow);
}

.body {
  /* Slightly tighter top-padding so the first row's icon-button-centered
     content (breadcrumb + 24px action buttons) reads optically flush with
     the symmetric left/right/bottom inset, instead of sitting ~5px below. */
  padding: var(--primitives-space-16) var(--primitives-space-20) var(--primitives-space-20);
  display: flex;
  flex-direction: column;
  gap: var(--primitives-space-8);
}

@media (max-width: 700px) {
  .body {
    padding: var(--primitives-space-8) var(--primitives-space-12) var(--primitives-space-12);
  }
}
</style>
