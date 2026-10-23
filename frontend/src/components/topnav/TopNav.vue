<script setup lang="ts">
import AppMenu from './AppMenu.vue';
import DevUserSwitcher from './DevUserSwitcher.vue';

defineProps<{
  /** Whether to include the "Zoeken" item in the dropdown. Pages without
   *  searchable content (Settings) should pass `false`. */
  showSearch?: boolean;
}>();
</script>

<template>
  <header :class="['page-column', $style.header]">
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
    <nldd-button
      appearance="neutral-base"
      text="Menu"
      start-icon="menu"
      no-highlight-border
      :class="$style.menuButton"
    >
      <AppMenu
        slot="popup"
        :show-search="showSearch"
      />
    </nldd-button>
  </header>

  <DevUserSwitcher />
</template>

<style module>
.header {
  /* Part of the page, not a bar over it: no frame, no background, and it
     scrolls away with everything else. The column itself comes from
     .page-column, so the row shares its gutter with the page title below. */
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--primitives-space-16);
  padding-block: var(--primitives-space-16);
}

.brand {
  display: inline-flex;
  align-items: center;
  /* W-block flows into "aggle" as one wordmark ([W]aggle). */
  gap: var(--primitives-space-4);
  padding: 4px;
  margin: -4px;
  border-radius: var(--primitives-corner-radius-xs);
  color: var(--semantics-content-color);
  text-decoration: none;
}

.logo {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  /* Block and letter step up together with the wordmark, so the mark keeps
     its proportions at every breakpoint. */
  width: var(--primitives-space-40);
  height: var(--primitives-space-40);
  background: var(--semantics-links-color);
  color: var(--color-primary-fg);
  border-radius: var(--primitives-corner-radius-sm);
  font-size: var(--primitives-font-size-300);
  font-weight: var(--primitives-font-weight-body-bold);
  line-height: 1;
  flex-shrink: 0;
}

.wordmark {
  /* The page title's own scale (nldd-title size 3), on NLDD's breakpoints:
     brand and title stay the same size at every width instead of drifting
     apart above 1008px, where the title steps up and a fixed size would not. */
  font: var(--primitives-font-display-3-sm);
  white-space: nowrap;
  letter-spacing: -0.01em;
}

.menuButton {
  /* The wordmark's larger type carries its baseline lower than the button
     label, so nudge them onto one line (measured per wordmark size on the
     rendered baselines). A relative offset, not a margin: a flex row centres the margin
     box, so a margin only shifts by half of itself. Baseline alignment is no
     help either - nldd-button does not expose the label's baseline to the row. */
  position: relative;
  top: 3px;
}

@media (min-width: 641px) {
  .header {
    /* Wordmark centred on the column, the button at its right edge. */
    display: grid;
    grid-template-columns: 1fr auto 1fr;
  }

  .brand {
    grid-column: 2;
  }

  .menuButton {
    justify-self: end;
  }

  .wordmark {
    font: var(--primitives-font-display-3-md);
  }
}

@media (min-width: 1008px) {
  .wordmark {
    font: var(--primitives-font-display-3-lg);
  }

  .menuButton {
    top: 5px;
  }

  .logo {
    width: var(--primitives-space-48);
    height: var(--primitives-space-48);
    font-size: var(--primitives-font-size-500);
  }
}
</style>
