<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';

import AppMenu from './AppMenu.vue';
import DevUserSwitcher from './DevUserSwitcher.vue';

defineProps<{
  /** Whether to include the "Zoeken" item in the dropdown. Pages without
   *  searchable content (Settings) should pass `false`. */
  showSearch?: boolean;
}>();

const headerRef = ref<HTMLElement | null>(null);
const buttonRef = ref<HTMLElement | null>(null);
/** Where the fixed Menu button sits: level with the header row for as long as
 *  that row is on screen - which is what keeps it clear of the status banners
 *  above it - and parked at the top once the row has scrolled away. */
const menuTop = ref('');
let frame = 0;

function placeMenuButton() {
  frame = 0;
  const row = headerRef.value?.getBoundingClientRect();
  const button = buttonRef.value?.getBoundingClientRect();
  if (!row || !button) return;
  const level = row.top + (row.height - button.height) / 2;
  menuTop.value = `${Math.max(16, Math.round(level))}px`;
}

function schedulePlacement() {
  if (frame) return;
  frame = requestAnimationFrame(placeMenuButton);
}

let bodyResize: ResizeObserver | null = null;

onMounted(() => {
  placeMenuButton();
  window.addEventListener('scroll', schedulePlacement, { passive: true });
  // The row also moves without a scroll: a status banner arrives once its
  // query resolves and pushes everything down. Watching the body catches
  // that, and window resizes with it.
  bodyResize = new ResizeObserver(schedulePlacement);
  bodyResize.observe(document.body);
});

onBeforeUnmount(() => {
  window.removeEventListener('scroll', schedulePlacement);
  bodyResize?.disconnect();
  if (frame) cancelAnimationFrame(frame);
});
</script>

<template>
  <header
    ref="headerRef"
    :class="['page-column', $style.header]"
    :style="{ '--menu-top': menuTop }"
  >
    <RouterLink
      to="/"
      :class="$style.brand"
      aria-label="Waggle, naar de inbox"
    >
      <span :class="$style.logo" aria-hidden="true">W</span>
      <span :class="$style.wordmark" aria-hidden="true">aggle</span>
    </RouterLink>
    <nldd-button
      ref="buttonRef"
      variant="neutral-base"
      text="Menu"
      start-icon="menu"
      :class="$style.menuButton"
    >
      <AppMenu slot="popup" :show-search="showSearch" />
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
  /* In the row on small screens: the wordmark's larger type carries its
     baseline ~3px lower than the button label, so nudge them onto one line
     (measured on the rendered glyph lines). A relative offset, not a margin:
     a flex row centres the margin box, so a margin only shifts by half of
     itself. Baseline alignment is no help either - nldd-button does not
     expose the label's baseline to the row. */
  position: relative;
  top: 3px;
}

@media (min-width: 641px) {
  .header {
    /* The button leaves the flow, so the wordmark centres on its own. */
    justify-content: center;
  }

  .wordmark {
    font: var(--primitives-font-display-3-md);
  }

  .menuButton {
    position: fixed;
    top: var(--menu-top, var(--primitives-space-16));
    right: var(--primitives-space-16);
    z-index: 150;
    /* Level 2, not the level-5 overlays shadow: it lifts the button off the
       text passing underneath without competing with the menu it opens. */
    box-shadow: var(--primitives-box-shadows-level-2);
    border-radius: var(--semantics-surfaces-corner-radius);
  }
}

@media (min-width: 1008px) {
  .wordmark {
    font: var(--primitives-font-display-3-lg);
  }

  .logo {
    width: var(--primitives-space-48);
    height: var(--primitives-space-48);
    font-size: var(--primitives-font-size-500);
  }
}
</style>
