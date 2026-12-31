<!--
  A page beside the menu: its title bar, the notices every page shows and the
  content. The content holds the h1, with PAGE_TITLE_ID. Once that has scrolled
  out of view, the bar shows the title.
-->
<script setup lang="ts">
import { computed } from 'vue';
import type { RouteLocationRaw } from 'vue-router';

import { useStepUp } from '../composables/useStepUp';
import { PAGE_TITLE_ID } from '../lib/pageFocus';
import type { PanelId } from '../stores/hiddenPanels';
import { menuBesidePage, menuHidden } from '../stores/menuPanel';
import WaggleBrand from './menu/WaggleBrand.vue';
import PageBanners from './PageBanners.vue';
import ShowPanelButtons from './panels/ShowPanelButtons.vue';

const props = defineProps<{
  title: string;
  /** The page this one was opened from, when that is not the menu. */
  parent?: { text: string; to: RouteLocationRaw };
  /** The hidden panels to bring back from here, when that is not just the menu. */
  hiddenPanels?: PanelId[];
}>();

const stepUp = useStepUp();
const panels = computed<PanelId[]>(() => props.hiddenPanels ?? (menuHidden.value ? ['menu'] : []));
</script>

<template>
  <nldd-page
    slot="main"
    landmarks="page"
    sticky-header
  >
    <div
      slot="header"
      :class="$style.bar"
    >
      <div
        v-if="panels.includes('menu')"
        :class="$style.brand"
      >
        <WaggleBrand />
      </div>
      <ShowPanelButtons
        :class="$style.show"
        :panels="panels"
      />
      <nldd-top-title-bar
        :class="$style.title"
        :text="title"
        :back-text="parent?.text ?? 'Menu'"
        :back-in-pane="parent !== undefined || !menuBesidePage || undefined"
        :collapse-anchor="PAGE_TITLE_ID"
        @back="stepUp(parent?.to ?? { name: 'menu' })"
      >
        <div
          v-if="$slots.toolbar"
          slot="toolbar"
        >
          <slot name="toolbar" />
        </div>
      </nldd-top-title-bar>
    </div>
    <PageBanners />
    <slot />
  </nldd-page>
</template>

<style module>
.bar {
  display: flex;
}

/* Where the menu has it. */
.brand {
  display: flex;
  flex: none;
  align-items: center;
  height: var(--semantics-controls-md-min-size);
  margin: var(--primitives-space-6) var(--primitives-space-8) 0 var(--primitives-space-16);
}

/* On the line of the title bar's own buttons. */
.show {
  flex: none;
  margin: var(--primitives-space-6) 0 0 var(--primitives-space-4);
}

.brand + .show {
  margin-inline-start: 0;
}

/* As high as with a title in it, so the page below stays put when the title
   comes in and when the menu goes away. */
.title {
  flex: 1;
  min-width: 0;
  min-height: calc(var(--primitives-space-6) + var(--semantics-controls-md-min-size));
}
</style>
