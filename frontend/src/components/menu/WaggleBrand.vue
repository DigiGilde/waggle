<!-- The name of the app, at the top left of the screen. Leads home. -->
<template>
  <RouterLink
    to="/"
    :class="$style.brand"
    aria-label="Waggle, naar Postvak"
  >
    <span
      :class="$style.logo"
      aria-hidden="true"
    >W</span>
    <span
      :class="$style.wordmark"
      aria-hidden="true"
    >aggle</span>
  </RouterLink>
</template>

<style module>
.brand {
  display: inline-flex;
  align-items: center;
  /* W-block flows into "aggle" as one wordmark ([W]aggle). */
  gap: var(--primitives-space-4);
  font: var(--primitives-font-display-3-sm);
  padding: 4px;
  margin: -4px;
  border-radius: var(--primitives-corner-radius-xs);
  color: var(--semantics-content-color);
}

.logo {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: var(--primitives-space-32);
  height: var(--primitives-space-32);
  background: var(--semantics-links-color);
  color: var(--color-primary-fg);
  border-radius: var(--primitives-corner-radius-sm);
  /* Size and line height are the wordmark's, so the W and "aggle" share a
     baseline. White on blue reads thinner than the word, hence the weight. */
  font-weight: var(--primitives-font-weight-display-extra-bold);
  flex-shrink: 0;
}

.wordmark {
  white-space: nowrap;
  letter-spacing: -0.01em;
}
</style>
