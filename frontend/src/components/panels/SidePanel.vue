<!--
  A panel between the menu and the page, with a list in the default slot. On a
  narrow screen it is a page of its own, or comes over the page in a PanelSheet.
-->
<script setup lang="ts">
import { computed } from 'vue';
import type { RouteLocationRaw } from 'vue-router';

import { useStepUp } from '../../composables/useStepUp';
import { ACTION_ICON } from '../../lib/cardIcons';
import { PAGE_TITLE_ID } from '../../lib/pageFocus';
import { useComposer } from '../../stores/composer';
import type { PanelId } from '../../stores/hiddenPanels';
import { closeSheet } from '../../stores/panelSheet';
import PageShell from '../PageShell.vue';
import HidePanelButton from './HidePanelButton.vue';
import ShowPanelButtons from './ShowPanelButtons.vue';

const props = defineProps<{
  panel: PanelId;
  title: string;
  supportingText?: string;
  /** Which of the two places beside a page it takes, or that it is in a PanelSheet. */
  place: 'primary-sidebar' | 'secondary-sidebar' | 'sheet';
  /** Whether it has the screen to itself. */
  isPage: boolean;
  /** Whether it holds what the address stands for, so that its title is the h1. */
  isOpened: boolean;
  /** The one before it, while that is out of view for lack of room. */
  parent?: { text: string; to?: RouteLocationRaw };
  canHide: boolean;
  /** The hidden panels to bring back from here. */
  hiddenPanels: PanelId[];
  /** The one before it, where that has no room and comes over the page. */
  sheetPanel?: PanelId;
}>();
/** To a parent without an address. */
const emit = defineEmits<{ back: [] }>();

/** The menu has its button at the other end. */
const before = computed(() => props.hiddenPanels.filter((id) => id !== 'menu'));

const inSheet = computed(() => props.place === 'sheet');
// Focus goes here when the panel is opened: the title in the bar cannot have it,
// and from outside the page the keys that scroll do nothing.
const openedAs = computed(() => (props.isOpened ? { 'id': PAGE_TITLE_ID, 'role': 'group', 'aria-label': props.title } : {}));

const composer = useComposer();
const stepUp = useStepUp();
function goBack(): void {
  if (props.parent?.to) stepUp(props.parent.to);
  else emit('back');
}
</script>

<template>
  <PageShell
    v-if="isPage"
    :title="title"
    :parent="parent?.to ? { text: parent.text, to: parent.to } : undefined"
    :sheet-panel="panel === 'channels' ? 'teams' : undefined"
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
    :slot="inSheet ? undefined : place"
    :accessible-label="title"
    :tabindex="inSheet ? -1 : undefined"
    sticky-header
  >
    <nldd-container
      slot="header"
      layout="row"
    >
      <nldd-container
        v-if="before.length > 0 || sheetPanel"
        layout="row"
        width="fit-content"
        padding-top="6"
        padding-left="4"
      >
        <ShowPanelButtons
          :panels="before"
          :sheets="sheetPanel && [sheetPanel]"
          in-panel
        />
      </nldd-container>
      <nldd-container min-width="0">
        <nldd-top-title-bar
          :text="title"
          :supporting-text="supportingText"
          :heading-level="isOpened ? 1 : 2"
          :back-text="parent?.text"
          :back-in-pane="parent !== undefined || undefined"
          :dismiss-text="inSheet ? 'Sluit' : undefined"
          @back="goBack"
        >
          <nldd-icon-button
            v-if="inSheet"
            slot="toolbar"
            appearance="neutral-transparent"
            :icon="ACTION_ICON.compose"
            text="Nieuw bericht"
            @click="closeSheet(() => composer.open())"
          />
          <nldd-container
            v-else-if="canHide || hiddenPanels.includes('menu')"
            slot="toolbar"
            layout="row"
            width="fit-content"
          >
            <ShowPanelButtons
              v-if="hiddenPanels.includes('menu')"
              :panels="['menu']"
            />
            <!-- Last, so it stays where it is when the menu goes. -->
            <HidePanelButton
              v-if="canHide"
              :panel="panel"
            />
          </nldd-container>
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
