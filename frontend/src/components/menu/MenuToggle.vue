<!-- In the menu it hides the menu, on a page without the menu it brings it back. -->
<script setup lang="ts">
import { nextTick } from 'vue';

import { hideMenu, menuHidden } from '../../stores/menuPanel';

const TOGGLE = '[data-menu-toggle]';
/** NLDD draws the menu a few frames after it has room again. */
const FOCUS_FRAMES = 10;

// The button that was pressed goes, so focus follows to the one that takes over.
function focusToggle(framesLeft: number): void {
  const button = document.querySelector<HTMLElement>(TOGGLE);
  button?.focus();
  if (framesLeft > 0 && (!button || document.activeElement !== button)) {
    requestAnimationFrame(() => focusToggle(framesLeft - 1));
  }
}

async function toggle(): Promise<void> {
  hideMenu(!menuHidden.value);
  await nextTick();
  focusToggle(FOCUS_FRAMES);
}
</script>

<template>
  <nldd-icon-button
    appearance="neutral-transparent"
    icon="sidebar-left"
    :text="menuHidden ? 'Menu tonen' : 'Menu verbergen'"
    data-menu-toggle
    @click="toggle"
  />
</template>
