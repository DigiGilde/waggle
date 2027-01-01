<!--
  A panel between the menu and the page, with a list in the default slot. On a
  narrow screen it is a page of its own, or comes over the page in a PanelSheet.
-->
<script setup lang="ts">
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
}>();
/** To a parent without an address. */
const emit = defineEmits<{ back: [] }>();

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
    v-else-if="place === 'sheet'"
    :accessible-label="title"
    tabindex="-1"
    sticky-header
  >
    <nldd-top-title-bar
      slot="header"
      :text="title"
      :supporting-text="supportingText"
      :heading-level="2"
      :back-text="parent?.text"
      dismiss-text="Sluit"
      @back="goBack"
    />
    <nldd-container
      layout="stack"
      gap="16"
      padding="16"
      padding-top="8"
    >
      <slot />
    </nldd-container>
  </nldd-page>
  <nldd-page
    v-else
    :slot="place"
    :accessible-label="title"
    sticky-header
  >
    <div
      slot="header"
      :class="$style.header"
    >
      <div
        v-if="parent"
        :class="$style.back"
      >
        <nldd-button
          size="sm"
          appearance="accent-transparent"
          start-icon="chevron-left"
          :text="parent.text"
          data-testid="panel-back"
          @click="goBack"
        />
      </div>
      <div :class="$style.bar">
        <ShowPanelButtons
          :class="$style.show"
          :panels="hiddenPanels"
        />
        <nldd-title
          :class="$style.title"
          size="display-5"
          :supporting-text="supportingText"
        >
          <component
            :is="isOpened ? 'h1' : 'h2'"
            :id="isOpened ? PAGE_TITLE_ID : undefined"
          >
            {{ title }}
          </component>
        </nldd-title>
        <HidePanelButton
          v-if="canHide"
          :panel="panel"
        />
      </div>
    </div>
    <nldd-container
      layout="stack"
      gap="16"
      padding="16"
    >
      <slot />
    </nldd-container>
  </nldd-page>
</template>

<style module>
.header {
  padding: var(--primitives-space-6) var(--primitives-space-16) var(--primitives-space-10);
}

/* Their icons stand where the title would start. */
.back {
  display: flex;
  align-items: center;
  min-height: var(--semantics-controls-md-min-size);
  margin-inline-start: calc(-1 * var(--primitives-space-12));
}

.show {
  flex: none;
  margin-inline-start: calc(-1 * var(--primitives-space-12));
}

/* On one line with the name above the menu, whatever stands below it. */
.title {
  flex: 1;
  min-width: 0;
  padding-block-start: var(--primitives-space-12);
  margin-block-end: calc(-1 * var(--primitives-space-12));
}

/* As high with the button as without it. */
.bar {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  min-height: var(--semantics-controls-md-min-size);
}
</style>
