<!-- The categories of a page with cards. Beside an open message stand the others of its category. -->
<script setup lang="ts">
import { computed } from 'vue';
import { useRoute, useRouter, type RouteLocationRaw } from 'vue-router';

import type { CardContentLookup } from '../../api/cardContent';
import { messageRoute, pageOf } from '../../lib/messageRoute';
import type { Card } from '../../types/api';
import { cardMatchesQuery, type CardListViewConfig, type CardSectionDef } from './cardListConfig';
import CardPage from './CardPage.vue';
import type { CategoryRow } from './CategoriesPanel.vue';
import CategoryPanes from './CategoryPanes.vue';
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

const router = useRouter();
const page = pageOf(useRoute());

/** The first one is what the address of the page itself shows. */
function routeTo(category: CardSectionDef): RouteLocationRaw {
  return { name: page, params: { category: category === props.config.sections[0] ? '' : category.slug } };
}

const sections = computed(() => props.cards && props.config.buildSections(props.cards, Date.now()));
const categories = computed<CategoryRow[]>(() => {
  return props.config.sections.map((s) => {
    const count = s.countFromTotal && props.completedTotal != null
      ? props.completedTotal
      : sections.value && s.pick(sections.value).length;
    return { key: s.key, text: s.label, icon: s.icon, count, to: routeTo(s), current: s === props.category };
  });
});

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
</script>

<template>
  <CategoryPanes
    :title="title"
    :categories="categories"
    :is-message="openId !== undefined"
    :has-messages="openId !== undefined"
    :hint-active="hintActive"
    @hint-close="emit('hintClose', $event)"
  >
    <template
      v-if="$slots.toolbar"
      #toolbar
    >
      <slot name="toolbar" />
    </template>
    <slot />
    <template #dock>
      <slot name="dock" />
    </template>
    <template #messages="{ hiddenPanels }">
      <MessagesPanel
        :key="category.key"
        :title="category.label"
        :query="query"
        :cards="messages"
        :content="content"
        :open-id="openId!"
        :route-to="routeToMessage"
        :hidden-panels="hiddenPanels"
        @pick="goToMessage"
      />
    </template>
    <template #message="place">
      <CardPage
        v-bind="place"
        :key="openId"
        :card-id="openId!"
        :previous="previous"
        :next="next"
        :tour-step="tourStep"
        @step="goToMessage"
        @tour-close="emit('tourClose', $event)"
      >
        <slot name="dock" />
      </CardPage>
    </template>
  </CategoryPanes>
</template>
