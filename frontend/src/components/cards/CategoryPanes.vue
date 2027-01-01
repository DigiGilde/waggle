<!--
  A page for one category of cards, and a panel beside it to go to another. The
  address says which one the page shows. Without room for the panel it comes
  over the page.
-->
<script setup lang="ts">
import { computed, ref, useTemplateRef, watch } from 'vue';
import { useRoute, type RouteLocationRaw } from 'vue-router';

import { useWidth } from '../../composables/useWidth';
import { setDocumentTitle } from '../../lib/documentTitle';
import { isMainPlace } from '../../lib/mainPlaces';
import { PAGE_TITLE_ID } from '../../lib/pageFocus';
import { isPanelHidden, type PanelId } from '../../stores/hiddenPanels';
import { hasBottomBar, menuHidden, offerPagePanel, widthBesideMenu } from '../../stores/menuPanel';
import type { Card } from '../../types/api';
import Hint from '../hints/Hint.vue';
import PageShell from '../PageShell.vue';
import PanelSheet from '../panels/PanelSheet.vue';
import CategoriesPanel, { type CategoryRow } from './CategoriesPanel.vue';
import type { CardListViewConfig, CardSectionDef } from './cardListConfig';

const props = defineProps<{
  /** What the categories are of. */
  title: string;
  config: CardListViewConfig;
  /** The one the page shows. */
  category: CardSectionDef;
  /** Not there while they are loading. */
  cards?: Card[];
  /** Server-side total for a `countFromTotal` section (e.g. capped Voltooid). */
  completedTotal?: number;
  /** The tour's step about the categories. */
  hintActive?: boolean;
}>();
const emit = defineEmits<{ hintClose: [reason: string] }>();

/** The two minimum widths in .panes, and the line between them. */
const SIDE_BY_SIDE_PX = 248 + 1 + 721;

const route = useRoute();
const page = route.name!;

/** The first one is what the address of the page itself shows. */
function routeTo(category: CardSectionDef): RouteLocationRaw {
  return { name: page, params: { category: category === props.config.sections[0] ? '' : category.slug } };
}

// The title of the route has no category in it. The router sets it on every
// change of the address, also one that keeps the category.
watch([() => route.fullPath, () => props.category], () => {
  setDocumentTitle(`${props.category.label} - ${props.title}`);
}, { immediate: true, flush: 'post' });

const rows = computed<CategoryRow[]>(() => {
  const sections = props.cards && props.config.buildSections(props.cards, Date.now());
  return props.config.sections.map((s) => {
    const count = s.countFromTotal && props.completedTotal != null
      ? props.completedTotal
      : sections && s.pick(sections).length;
    return { key: s.key, text: s.label, icon: s.icon, count, to: routeTo(s), current: s === props.category };
  });
});

const splitView = useTemplateRef<HTMLElement>('splitView');
const width = useWidth(splitView, widthBesideMenu());
const fits = computed(() => width.value >= SIDE_BY_SIDE_PX);
const hasPanel = computed(() => fits.value && !isPanelHidden('categories'));

const buttons = computed(() => {
  const menu: PanelId[] = menuHidden.value ? ['menu'] : [];
  if (hasPanel.value) return { panel: menu, page: [] };
  return { panel: [], page: fits.value ? [...menu, 'categories' as const] : menu };
});

const isSheetOpen = ref(false);
function openSheet(): void {
  isSheetOpen.value = true;
}
offerPagePanel(() => (fits.value ? undefined : openSheet));
// The item of this page in the bar at the bottom opens the panel. Leeslijst has none.
const needsButton = computed(() => !fits.value && !(hasBottomBar.value && isMainPlace(page)));
</script>

<template>
  <nldd-navigation-split-view
    ref="splitView"
    slot="main"
    :class="$style.panes"
  >
    <CategoriesPanel
      v-if="hasPanel"
      :rows="rows"
      place="primary-sidebar"
      :hidden-panels="buttons.panel"
    />
    <PanelSheet
      v-if="!fits"
      v-model:open="isSheetOpen"
      label="Categorieën"
    >
      <CategoriesPanel
        :rows="rows"
        place="sheet"
        :hidden-panels="[]"
        @pick="isSheetOpen = false"
      />
    </PanelSheet>
    <PageShell
      :title="category.label"
      :hidden-panels="buttons.page"
      :sheet-panel="needsButton ? 'categories' : undefined"
      @open-sheet="openSheet"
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
          :supporting-text="`Je berichten staan in categorieën, zodat je focus kan houden op het werk.\nDit is &quot;${category.label}&quot;. Sleep berichten omhoog als je ze meer urgentie wilt geven.`"
          placement="bottom"
          @close="emit('hintClose', $event)"
        >
          <nldd-title
            size="display-3"
            :class="$style.title"
          >
            <!-- A new one for each category, so it gets focus and is read out. -->
            <h1
              :id="PAGE_TITLE_ID"
              :key="category.key"
            >
              {{ category.label }}
            </h1>
          </nldd-title>
        </Hint>
      </nldd-container>
      <slot />
    </PageShell>
  </nldd-navigation-split-view>
</template>

<style module>
/* The page as in MenuLayout.vue, and for the same reason. */
.panes {
  --_navigation-split-view-primary-sidebar-min-width: 248px;
  --_navigation-split-view-main-min-width: 721px;
}

/* As wide as its text, so the tour points at the name and not at the middle of the page. */
.title {
  width: fit-content;
}
</style>
