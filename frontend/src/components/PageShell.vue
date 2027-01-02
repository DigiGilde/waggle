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
import { isPhone, menuBesidePage, menuHidden } from '../stores/menuPanel';
import WaggleBrand from './menu/WaggleBrand.vue';
import PageBanners from './PageBanners.vue';
import PageSection from './PageSection.vue';
import ShowPanelButtons from './panels/ShowPanelButtons.vue';

const props = defineProps<{
  title: string;
  /** The page this one was opened from, to lead back to. */
  parent?: { text: string; to: RouteLocationRaw };
  /** The hidden panels to bring back from here, when that is not just the menu. */
  hiddenPanels?: PanelId[];
  /** The panel that stands beside it where there is room, when that is not the menu. */
  sheetPanel?: PanelId;
}>();

const stepUp = useStepUp();
/** A phone has no room for a step back and the panel. The page that leads to has the panel too. */
const ownPanel = computed(() => (isPhone.value && props.parent ? undefined : props.sheetPanel));
const sheets = computed<PanelId[]>(() => [
  ...(menuBesidePage.value ? [] : ['menu' as const]),
  ...(ownPanel.value ? [ownPanel.value] : []),
]);
const panels = computed<PanelId[]>(() => props.hiddenPanels ?? (menuHidden.value ? ['menu'] : []));
const showsButtonAtStart = computed(() => !isPhone.value && panels.value.length + sheets.value.length > 0);
/** It belongs to the menu, and goes with it. Here only where there is no room for the menu. */
const showsBrand = computed(() => !menuBesidePage.value);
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
        v-if="showsBrand || showsButtonAtStart"
        layout="row"
        vertical-alignment="center"
        width="fit-content"
        min-height="50px"
        gap="8"
        padding-top="6"
        :padding-left="showsBrand ? '16' : '4'"
      >
        <WaggleBrand v-if="showsBrand" />
        <ShowPanelButtons
          v-if="!isPhone"
          :panels="panels"
          :sheets="sheets"
        />
      </nldd-container>
      <!-- Lets a long title end in "..." instead of making the page wider. -->
      <nldd-container min-width="0">
        <nldd-top-title-bar
          :text="title"
          :back-text="parent?.text"
          :back-in-pane="parent !== undefined || undefined"
          :collapse-anchor="PAGE_TITLE_ID"
          @back="parent && stepUp(parent.to)"
        >
          <nldd-container
            v-if="$slots.toolbar || isPhone"
            slot="toolbar"
            layout="row"
            width="fit-content"
          >
            <slot name="toolbar" />
            <!-- The last one, so it is in the same place on every page. -->
            <ShowPanelButtons
              v-if="isPhone"
              :panels="panels"
              :sheets="sheets"
              menu-last
            />
          </nldd-container>
        </nldd-top-title-bar>
      </nldd-container>
    </nldd-container>
    <PageBanners />
    <!-- For a page with sections of its own: one does not go in another. -->
    <slot name="sections">
      <PageSection
        padding-top="8"
        padding-bottom="24"
      >
        <slot />
      </PageSection>
    </slot>
  </nldd-page>
</template>
