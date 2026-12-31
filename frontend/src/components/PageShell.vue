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
    <!-- As high as with a title in it, so the page below stays put when the title
         comes in and when the menu goes away. -->
    <nldd-container
      slot="header"
      layout="row"
      min-height="50px"
    >
      <nldd-container
        v-if="panels.length > 0"
        width="fit-content"
        padding-top="6"
        padding-left="4"
      >
        <ShowPanelButtons :panels="panels" />
      </nldd-container>
      <!-- Lets a long title end in "..." instead of making the page wider. -->
      <nldd-container min-width="0">
        <nldd-top-title-bar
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
      </nldd-container>
    </nldd-container>
    <PageBanners />
    <slot />
  </nldd-page>
</template>
