<!--
  A page for one of a few categories, and a panel beside it to go to another.
  The address says which one the page shows. Without room for the panel it comes
  over the page. With a message open the page is that of the message.
-->
<script setup lang="ts">
import { computed, useTemplateRef, watch } from 'vue';
import { useRoute, useRouter, type RouteLocationRaw } from 'vue-router';

import { useStepUp } from '../../composables/useStepUp';
import { useWidth } from '../../composables/useWidth';
import { cardPanes } from '../../lib/cardPanes';
import { setDocumentTitle } from '../../lib/documentTitle';
import { PAGE_TITLE_ID } from '../../lib/pageFocus';
import { isPanelHidden, type PanelId } from '../../stores/hiddenPanels';
import { menuBesidePage, widthBesideMenu } from '../../stores/menuPanel';
import { closeSheet, sheetHost, sheetPanel, showInSheet } from '../../stores/panelSheet';
import Hint from '../hints/Hint.vue';
import PageShell from '../PageShell.vue';
import CategoriesPanel, { type CategoryRow } from './CategoriesPanel.vue';

const props = defineProps<{
  /** What the categories are of. */
  title: string;
  /** One of them is the current one: the page shows it. */
  categories: CategoryRow[];
  /** Whether the page shows a message, in place of the category. */
  isMessage: boolean;
  /** Whether the others of its category are in a panel beside that message. */
  hasMessages?: boolean;
  /** The tour's step about the categories. */
  hintActive?: boolean;
}>();
const emit = defineEmits<{ hintClose: [reason: string] }>();
defineSlots<{
  default(): unknown;
  toolbar?(): unknown;
  dock?(): unknown;
  messages?(panel: { hiddenPanels: PanelId[] }): unknown;
  /** What CardPage takes from the page it is on. */
  message(page: {
    parent: { text: string; to: RouteLocationRaw };
    hiddenPanels: PanelId[];
    sheetPanel?: PanelId;
  }): unknown;
}>();

const route = useRoute();
const router = useRouter();
const stepUp = useStepUp();
const current = computed(() => props.categories.find((c) => c.current)!);

// The title of the route has no category in it. The router sets it on every
// change of the address, also one that keeps the category. That of a message
// stays as it is, which keeps its sender out of the browser history.
watch([() => route.fullPath, () => current.value.text], () => {
  if (!props.isMessage) setDocumentTitle(`${current.value.text} - ${props.title}`);
}, { immediate: true, flush: 'post' });

function onPick(key: string): void {
  closeSheet();
  const picked = props.categories.find((c) => c.key === key)!;
  // Going to where the reader is would take that page to its top.
  if (!picked.current) void router.push(picked.to);
  else if (props.isMessage) stepUp(picked.to);
}

const splitView = useTemplateRef<HTMLElement>('splitView');
const width = useWidth(splitView, widthBesideMenu());
const panes = computed(() => cardPanes({
  width: width.value,
  sideBySide: menuBesidePage.value,
  hasMessages: props.hasMessages,
  isHidden: isPanelHidden,
}));

/** Not where the menu stands beside a message: the list of the message has them. */
const needsSheet = computed(() => !panes.value.fitsCategories && !(props.isMessage && menuBesidePage.value));
const isInSheet = computed(() => sheetPanel.value === 'categories' && sheetHost.value !== null);
watch(needsSheet, () => {
  if (isInSheet.value) closeSheet();
});
</script>

<template>
  <!-- Keyed: it reads the widths in .panes once. -->
  <nldd-navigation-split-view
    :key="String(hasMessages)"
    ref="splitView"
    slot="main"
    :class="[$style.panes, hasMessages && $style.besideMessage]"
  >
    <CategoriesPanel
      v-if="panes.shown.includes('categories')"
      :rows="categories"
      place="primary-sidebar"
      :hidden-panels="panes.buttons.categories"
      @pick="onPick"
    />
    <Teleport
      v-if="isInSheet"
      :to="sheetHost"
    >
      <CategoriesPanel
        :rows="categories"
        place="sheet"
        :parent="menuBesidePage ? undefined : { text: 'Menu' }"
        :hidden-panels="[]"
        @back="showInSheet('menu')"
        @pick="onPick"
      />
    </Teleport>
    <slot
      v-if="panes.shown.includes('messages')"
      name="messages"
      :hidden-panels="panes.buttons.messages"
    />
    <slot
      v-if="isMessage"
      name="message"
      :parent="{ text: current.text, to: current.to }"
      :hidden-panels="panes.buttons.main"
      :sheet-panel="needsSheet ? 'categories' : undefined"
    />
    <PageShell
      v-else
      :title="current.text"
      :hidden-panels="panes.buttons.main"
      :sheet-panel="needsSheet ? 'categories' : undefined"
    >
      <template
        v-if="$slots.toolbar"
        #toolbar
      >
        <slot name="toolbar" />
      </template>
      <!-- As much room above it as a title in .page-column has (base.css). -->
      <nldd-container
        class="page-column"
        padding-top="8"
      >
        <Hint
          :active="!!hintActive"
          text="Categorieën"
          :supporting-text="`Je berichten staan in categorieën, zodat je focus kan houden op het werk.\nDit is &quot;${current.text}&quot;. Sleep berichten omhoog als je ze meer urgentie wilt geven.`"
          placement="bottom"
          @close="emit('hintClose', $event)"
        >
          <!-- As wide as its text, so the tour points at the name and not at the middle of the page. -->
          <nldd-container width="fit-content">
            <nldd-title size="display-3">
              <!-- A new one for each category, so it gets focus and is read out. -->
              <h1
                :id="PAGE_TITLE_ID"
                :key="current.key"
              >
                {{ current.text }}
              </h1>
            </nldd-title>
          </nldd-container>
        </Hint>
      </nldd-container>
      <slot />
      <slot name="dock" />
    </PageShell>
  </nldd-navigation-split-view>
</template>

<style module>
/* As in lib/cardPanes.ts, which decides what shows. NLDD follows. The page as
   in MenuLayout.vue, and for the same reason. */
.panes {
  --_navigation-split-view-primary-sidebar-min-width: 248px;
  --_navigation-split-view-secondary-sidebar-min-width: 320px;
  --_navigation-split-view-main-min-width: 721px;
}

.besideMessage {
  --_navigation-split-view-main-min-width: 480px;
}
</style>
