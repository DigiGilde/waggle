<!--
  A page with cards, and a panel beside it with its categories. The address
  says which one the page shows, or all of them. Without room for the panel, the
  page is what there is: with all of them, it has a heading to fold each.
-->
<script setup lang="ts">
import { computed, useTemplateRef, watch } from 'vue';
import { useRoute, useRouter, type RouteLocationRaw } from 'vue-router';

import { useWidth } from '../../composables/useWidth';
import { setDocumentTitle } from '../../lib/documentTitle';
import { PAGE_TITLE_ID } from '../../lib/pageFocus';
import { isPlainClick } from '../../lib/plainClick';
import { isPanelHidden, type PanelId } from '../../stores/hiddenPanels';
import { menuHidden, widthBesideMenu } from '../../stores/menuPanel';
import type { Card } from '../../types/api';
import PageShell from '../PageShell.vue';
import SidePanel from '../panels/SidePanel.vue';
import type { CardListViewConfig, CardSectionDef } from './cardListConfig';

const props = defineProps<{
  title: string;
  icon: string;
  config: CardListViewConfig;
  /** The one the page shows. Without one it shows all. */
  category?: CardSectionDef;
  /** Not there while they are loading. */
  cards?: Card[];
  /** See CardListView. */
  completedTotal?: number;
}>();

/** The two minimum widths in .panes, and the line between them. */
const SIDE_BY_SIDE_PX = 248 + 1 + 721;

const router = useRouter();
const route = useRoute();
const page = route.name!;

function routeTo(category?: CardSectionDef): RouteLocationRaw {
  return { name: page, params: { category: category?.slug ?? '' } };
}

// The title of the route is the one of the whole page. The router sets it on
// every change of the address, also one that keeps the category.
watch([() => route.fullPath, () => props.category], () => {
  if (props.category) setDocumentTitle(`${props.category.label} - ${props.title}`);
}, { immediate: true, flush: 'post' });

const rows = computed(() => {
  const sections = props.cards && props.config.buildSections(props.cards, Date.now());
  return [
    { key: '', text: 'Alles', icon: props.icon, count: undefined, to: routeTo(), current: !props.category },
    ...props.config.sections.flatMap((s) => {
      if (s.kind !== 'cards') return [];
      const count = s.countFromTotal && props.completedTotal != null
        ? props.completedTotal
        : sections && s.pick(sections).length;
      return { key: s.key, text: s.label, icon: s.icon, count, to: routeTo(s), current: s === props.category };
    }),
  ];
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

function onClick(e: MouseEvent, row: { to: RouteLocationRaw; current: boolean }): void {
  if (!isPlainClick(e)) return;
  e.preventDefault();
  // Going to where the reader is would take that page to its top.
  if (!row.current) void router.push(row.to);
}
</script>

<template>
  <nldd-navigation-split-view
    ref="splitView"
    slot="main"
    :class="$style.panes"
  >
    <SidePanel
      v-if="hasPanel"
      panel="categories"
      title="Categorieën"
      place="primary-sidebar"
      :is-page="false"
      :is-opened="false"
      can-hide
      :hidden-panels="buttons.panel"
    >
      <nldd-list
        type="navigation"
        accessible-label="Categorieën"
        dividers="on-touch"
      >
        <nldd-list-item
          v-for="row in rows"
          :key="row.key"
          :href="router.resolve(row.to).href"
          :current="row.current || undefined"
          @click="onClick($event, row)"
        >
          <nldd-icon-cell
            size="20"
            :icon="row.icon"
          />
          <nldd-spacer-cell size="12" />
          <nldd-text-cell :text="row.text" />
          <nldd-text-cell
            v-if="row.count !== undefined"
            width="fit-content"
            color="secondary"
            :text="String(row.count)"
          />
        </nldd-list-item>
      </nldd-list>
    </SidePanel>
    <PageShell
      :title="category?.label ?? title"
      :parent="category && !hasPanel ? { text: title, to: routeTo() } : undefined"
      :hidden-panels="buttons.page"
    >
      <template
        v-if="$slots.toolbar"
        #toolbar
      >
        <slot name="toolbar" />
      </template>
      <nldd-title
        size="display-3"
        class="page-column"
      >
        <!-- A new one for each category, so it gets focus and is read out. -->
        <h1
          :id="PAGE_TITLE_ID"
          :key="category?.key"
        >
          {{ category?.label ?? title }}
        </h1>
      </nldd-title>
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
</style>
