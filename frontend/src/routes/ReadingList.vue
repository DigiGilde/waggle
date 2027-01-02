<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useQueryClient } from '@tanstack/vue-query';

import { useReadingList } from '../api/hooks';
import { useCardsContent } from '../api/cardContent';
import { prefetchMentionsForCards } from '../api/mentions';
import CardListView from '../components/cards/CardListView.vue';
import SearchButton from '../components/cards/SearchButton.vue';
import CardCategories from '../components/cards/CardCategories.vue';
import RetentionIntroBanner from '../components/RetentionIntroBanner.vue';
import { readingListCardListConfig, sectionBySlug } from '../components/cards/cardListConfig';
import { messageRoute, openMessageId } from '../lib/messageRoute';

const route = useRoute();
const router = useRouter();
const category = computed(() => sectionBySlug(readingListCardListConfig, route.params.category));
const openId = computed(() => openMessageId(route));
const query = ref('');

function openMessage(id: string): void {
  void router.push(messageRoute('reading-list', id, category.value.slug));
}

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
</script>

<template>
  <CardCategories
    title="Leeslijst"
    :config="readingListCardListConfig"
    :category="category"
    :cards="data?.items"
    :content="cardContent"
    :query="query"
    :open-id="openId"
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
      v-model:query="query"
      :cards="data?.items ?? []"
      :content="cardContent"
      :config="readingListCardListConfig"
      :category="category"
      @open-card="openMessage"
    />
  </CardCategories>
</template>
