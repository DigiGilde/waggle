<script setup lang="ts">
import { computed, defineAsyncComponent, watch } from 'vue';
import { useRoute } from 'vue-router';
import { useQueryClient } from '@tanstack/vue-query';

import { useReadingList } from '../api/hooks';
import { useCardsContent } from '../api/cardContent';
import { prefetchMentionsForCards } from '../api/mentions';
import { useSelectedCard } from '../composables/useSelectedCard';
import CardListView from '../components/cards/CardListView.vue';
import SearchButton from '../components/cards/SearchButton.vue';
import CategoryPanes from '../components/cards/CategoryPanes.vue';
import RetentionIntroBanner from '../components/RetentionIntroBanner.vue';
import { readingListCardListConfig, sectionBySlug } from '../components/cards/cardListConfig';
import { TRACK_ICON } from '../lib/cardIcons';

// See NogTeDoen.vue: modal is async-loaded so CodeMirror stays out of the
// eagerly-loaded shared chunk.
const CardDetailsModal = defineAsyncComponent(
  () => import('../components/cards/CardDetailsModal.vue'),
);

const route = useRoute();
const category = computed(() => sectionBySlug(readingListCardListConfig, route.params.category));

const { data, isLoading } = useReadingList();

const cardContent = useCardsContent(computed(() => (data.value?.items ?? []).map((c) => c.id)));

// Warm the @-mention cache per channel once the messages arrive (they carry
// the @-tokens), so rows paint already-resolved (no per-card delay/reflow).
const qc = useQueryClient();
watch(
  [() => data.value?.items, cardContent] as const,
  ([items, lookup]) => {
    if (items && items.length) prefetchMentionsForCards(qc, items, lookup.content);
  },
  { immediate: true },
);

const { selected, open: openCard, close: closeCard } = useSelectedCard(
  () => data.value?.items ?? [],
);
// Back leaves the card too, as it does when it leads to another page.
watch(category, closeCard);
</script>

<template>
  <CategoryPanes
    title="Leeslijst"
    :icon="TRACK_ICON.reading_list"
    :config="readingListCardListConfig"
    :category="category"
    :cards="data?.items"
  >
    <template #toolbar>
      <SearchButton />
    </template>
    <RetentionIntroBanner />
    <nldd-activity-indicator
      v-if="isLoading"
      show-text
      text="Items laden"
    />
    <CardListView
      v-else
      :cards="data?.items ?? []"
      :content="cardContent"
      :config="readingListCardListConfig"
      :category="category"
      @open-card="openCard"
    />
    <CardDetailsModal
      v-if="selected"
      :card="selected"
      @close="closeCard"
      @step="openCard"
    />
  </CategoryPanes>
</template>
