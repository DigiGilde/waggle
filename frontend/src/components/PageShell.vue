<!--
  A page beside the menu: its title bar, the notices every page shows and the
  content. The content holds the h1, with PAGE_TITLE_ID. Once that has scrolled
  out of view, the bar shows the title.
-->
<script setup lang="ts">
import type { RouteLocationRaw } from 'vue-router';

import { useStepUp } from '../composables/useStepUp';
import { PAGE_TITLE_ID } from '../lib/pageFocus';
import { menuHidden } from '../stores/menuPanel';
import MenuToggle from './menu/MenuToggle.vue';
import PageBanners from './PageBanners.vue';

defineProps<{
  title: string;
  /** The page this one was opened from, when that is not the menu. */
  parent?: { text: string; to: RouteLocationRaw };
}>();

const stepUp = useStepUp();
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
        v-if="menuHidden"
        width="fit-content"
        padding-top="6"
        padding-left="4"
      >
        <MenuToggle />
      </nldd-container>
      <!-- Lets a long title end in "..." instead of making the page wider. -->
      <nldd-container min-width="0">
        <nldd-top-title-bar
          :text="title"
          :back-text="parent?.text ?? 'Menu'"
          :back-in-pane="parent !== undefined || undefined"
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
