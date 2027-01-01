<!--
  A page for one category of cards, and a panel beside it to go to another. The
  address says which one the page shows. Without room for the panel it comes
  over the page. With a message open the page is that of the message, and the
  other messages of its category are in a panel beside it.
-->
<script setup lang="ts">
import { computed, useTemplateRef, watch } from 'vue';
import { useRoute, useRouter, type RouteLocationRaw } from 'vue-router';

import type { CardContentLookup } from '../../api/cardContent';
import { useStepUp } from '../../composables/useStepUp';
import { useWidth } from '../../composables/useWidth';
import { cardPanes } from '../../lib/cardPanes';
import { setDocumentTitle } from '../../lib/documentTitle';
import { messageRoute, pageOf } from '../../lib/messageRoute';
import { PAGE_TITLE_ID } from '../../lib/pageFocus';
import { isPanelHidden } from '../../stores/hiddenPanels';
import { menuBesidePage, widthBesideMenu } from '../../stores/menuPanel';
import { closeSheet, sheetHost, sheetPanel, showInSheet } from '../../stores/panelSheet';
import type { Card } from '../../types/api';
import Hint from '../hints/Hint.vue';
import PageShell from '../PageShell.vue';
import { cardMatchesQuery, type CardListViewConfig, type CardSectionDef } from './cardListConfig';
import CardPage from './CardPage.vue';
import CategoriesPanel, { type CategoryRow } from './CategoriesPanel.vue';
import MessagesPanel from './MessagesPanel.vue';

const props = defineProps<{
  /** What the categories are of. */
  title: string;
  config: CardListViewConfig;
  /** The one the page shows. */
  category: CardSectionDef;
  /** Not there while they are loading. */
  cards?: Card[];
  content: CardContentLookup;
  /** What the list is narrowed down to. */
  query: string;
  /** The message the page shows, in place of the category. */
  openId?: string;
  /** Server-side total for a `countFromTotal` section (e.g. capped Voltooid). */
  completedTotal?: number;
  /** The tour's step about the categories. */
  hintActive?: boolean;
  /** Its step within the message. Absent outside the tour. */
  tourStep?: number;
}>();
const emit = defineEmits<{ hintClose: [reason: string]; tourClose: [reason: string] }>();

const route = useRoute();
const router = useRouter();
const stepUp = useStepUp();
const page = pageOf(route);

/** The first one is what the address of the page itself shows. */
function routeTo(category: CardSectionDef): RouteLocationRaw {
  return { name: page, params: { category: category === props.config.sections[0] ? '' : category.slug } };
}

// The title of the route has no category in it. The router sets it on every
// change of the address, also one that keeps the category. That of a message
// stays as it is, which keeps its sender out of the browser history.
watch([() => route.fullPath, () => props.category], () => {
  if (!props.openId) setDocumentTitle(`${props.category.label} - ${props.title}`);
}, { immediate: true, flush: 'post' });

const sections = computed(() => props.cards && props.config.buildSections(props.cards, Date.now()));
const rows = computed<CategoryRow[]>(() => {
  return props.config.sections.map((s) => {
    const count = s.countFromTotal && props.completedTotal != null
      ? props.completedTotal
      : sections.value && s.pick(sections.value).length;
    return { key: s.key, text: s.label, icon: s.icon, count, to: routeTo(s), current: s === props.category };
  });
});

function onPickCategory(key: string): void {
  const picked = props.config.sections.find((s) => s.key === key)!;
  const isCurrent = picked === props.category;
  if (isCurrent && props.openId) {
    const leave = () => stepUp(routeTo(picked));
    // The list moves focus to the card that was opened.
    if (isInSheet.value) closeSheet(leave);
    else leave();
    return;
  }
  closeSheet();
  // Going to where the reader is would take that page to its top.
  if (!isCurrent) void router.push(routeTo(picked));
}

/** The messages of the list, to go from one to the next. */
const messages = computed(() => (sections.value ? props.category.pick(sections.value) : [])
  .filter((c) => cardMatchesQuery(c, props.query, props.content.content(c.id))));
const openAt = computed(() => messages.value.findIndex((c) => c.id === props.openId));
const previous = computed(() => messages.value[openAt.value - 1]?.id);
const next = computed(() => (openAt.value === -1 ? undefined : messages.value[openAt.value + 1]?.id));

function routeToMessage(id: string): RouteLocationRaw {
  return messageRoute(page, id, props.category.slug);
}
/** In place of the one that was open, so that back leads to the list in one step. */
function goToMessage(id: string): void {
  void router.replace(routeToMessage(id));
}

const splitView = useTemplateRef<HTMLElement>('splitView');
const width = useWidth(splitView, widthBesideMenu());
const panes = computed(() => cardPanes({
  width: width.value,
  sideBySide: menuBesidePage.value,
  isMessage: props.openId !== undefined,
  isHidden: isPanelHidden,
}));

const isBesideList = computed(() => panes.value.shown.includes('messages'));
/** What has no room beside the page. */
const overPage = computed(() => (panes.value.fitsCategories ? undefined : 'categories'));
const isInSheet = computed(() => sheetPanel.value === 'categories' && sheetHost.value !== null);
watch(overPage, () => {
  if (isInSheet.value) closeSheet();
});
</script>

<template>
  <!-- Keyed: it reads the widths in .panes once. -->
  <nldd-navigation-split-view
    :key="openId ? 'message' : 'list'"
    ref="splitView"
    slot="main"
    :class="[$style.panes, openId && $style.besideMessage]"
  >
    <CategoriesPanel
      v-if="panes.shown.includes('categories')"
      :rows="rows"
      place="primary-sidebar"
      :hidden-panels="panes.buttons.categories"
      @pick="onPickCategory"
    />
    <Teleport
      v-if="isInSheet"
      :to="sheetHost"
    >
      <CategoriesPanel
        :rows="rows"
        place="sheet"
        :parent="menuBesidePage ? undefined : { text: 'Menu' }"
        :hidden-panels="[]"
        @back="showInSheet('menu')"
        @pick="onPickCategory"
      />
    </Teleport>
    <MessagesPanel
      v-if="openId && isBesideList"
      :key="category.key"
      :title="category.label"
      :query="query"
      :cards="messages"
      :content="content"
      :open-id="openId"
      :route-to="routeToMessage"
      :hidden-panels="panes.buttons.messages"
      :sheet-panel="overPage"
      @pick="goToMessage"
    />
    <CardPage
      v-if="openId"
      :key="openId"
      :card-id="openId"
      :parent="{ text: category.label, to: routeTo(category) }"
      :is-beside-list="isBesideList"
      :hidden-panels="panes.buttons.main"
      :sheet-panel="isBesideList ? undefined : overPage"
      :previous="previous"
      :next="next"
      :tour-step="tourStep"
      @step="goToMessage"
      @tour-close="emit('tourClose', $event)"
    >
      <slot name="dock" />
    </CardPage>
    <PageShell
      v-else
      :title="category.label"
      :hidden-panels="panes.buttons.main"
      :sheet-panel="overPage"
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
          <!-- As wide as its text, so the tour points at the name and not at the middle of the page. -->
          <nldd-container width="fit-content">
            <nldd-title size="display-3">
              <!-- A new one for each category, so it gets focus and is read out. -->
              <h1
                :id="PAGE_TITLE_ID"
                :key="category.key"
              >
                {{ category.label }}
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
