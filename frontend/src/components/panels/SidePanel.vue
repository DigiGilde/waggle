<!--
  A panel between the menu and the page, with a list in the default slot. On a
  narrow screen it is a page of its own.
-->
<script setup lang="ts">
import { computed } from 'vue';
import type { RouteLocationRaw } from 'vue-router';

import { useStepUp } from '../../composables/useStepUp';
import { PAGE_TITLE_ID } from '../../lib/pageFocus';
import type { PanelId } from '../../stores/hiddenPanels';
import PageShell from '../PageShell.vue';
import HidePanelButton from './HidePanelButton.vue';
import ShowPanelButtons from './ShowPanelButtons.vue';

const props = defineProps<{
  panel: PanelId;
  title: string;
  supportingText?: string;
  /** Which of the two places beside a page it takes. */
  place: 'primary-sidebar' | 'secondary-sidebar';
  /** Whether it has the screen to itself. */
  isPage: boolean;
  /** Whether it holds what the address stands for, so that its title is the h1. */
  isOpened: boolean;
  /** The one before it, while that is out of view for lack of room. */
  parent?: { text: string; to: RouteLocationRaw };
  canHide: boolean;
  /** The hidden panels to bring back from here. */
  hiddenPanels: PanelId[];
}>();

// Focus goes here when the panel is opened: the title in the bar cannot have it,
// and from outside the page the keys that scroll do nothing.
const openedAs = computed(() => (props.isOpened ? { 'id': PAGE_TITLE_ID, 'role': 'group', 'aria-label': props.title } : {}));

const stepUp = useStepUp();
function goBack(): void {
  if (props.parent) stepUp(props.parent.to);
}
</script>

<template>
  <PageShell
    v-if="isPage"
    :title="title"
    :parent="parent"
  >
    <nldd-title
      size="display-3"
      class="page-column"
      :supporting-text="supportingText"
    >
      <h1 :id="PAGE_TITLE_ID">
        {{ title }}
      </h1>
    </nldd-title>
    <nldd-container
      class="page-column"
      layout="stack"
      gap="16"
      padding-top="16"
    >
      <slot />
    </nldd-container>
  </PageShell>
  <nldd-page
    v-else
    :slot="place"
    :accessible-label="title"
    sticky-header
  >
    <nldd-container
      slot="header"
      layout="row"
    >
      <nldd-container
        v-if="hiddenPanels.length > 0"
        width="fit-content"
        padding-top="6"
        padding-left="4"
      >
        <ShowPanelButtons :panels="hiddenPanels" />
      </nldd-container>
      <nldd-container min-width="0">
        <nldd-top-title-bar
          :text="title"
          :supporting-text="supportingText"
          :heading-level="isOpened ? 1 : 2"
          :back-text="parent?.text"
          :back-in-pane="parent !== undefined || undefined"
          @back="goBack"
        >
          <HidePanelButton
            v-if="canHide"
            slot="toolbar"
            :panel="panel"
          />
        </nldd-top-title-bar>
      </nldd-container>
    </nldd-container>
    <nldd-container
      v-bind="openedAs"
      layout="stack"
      gap="16"
      padding="16"
    >
      <slot />
    </nldd-container>
  </nldd-page>
</template>
