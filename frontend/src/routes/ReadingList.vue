<script setup lang="ts">
import { defineAsyncComponent, watch } from 'vue';
import { useQueryClient } from '@tanstack/vue-query';

import { computed } from 'vue';

import { useReadingList } from '../api/hooks';
import { useCardsContent } from '../api/cardContent';
import { prefetchMentionsForCards } from '../api/mentions';
import { useSelectedCard } from '../composables/useSelectedCard';
import CardListView from '../components/cards/CardListView.vue';
import SearchButton from '../components/cards/SearchButton.vue';
import PageShell from '../components/PageShell.vue';
import RetentionIntroBanner from '../components/RetentionIntroBanner.vue';
import { readingListCardListConfig } from '../components/cards/cardListConfig';

// See NogTeDoen.vue: modal is async-loaded so CodeMirror stays out of the
// eagerly-loaded shared chunk.
const CardDetailsModal = defineAsyncComponent(
  () => import('../components/cards/CardDetailsModal.vue'),
);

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
</script>

<template>
  <PageShell title="Leeslijst">
    <template #toolbar>
      <SearchButton />
    </template>
    <nldd-title
      size="display-3"
      class="page-column"
    >
      <h1 id="page-title">Leeslijst</h1>
    </nldd-title>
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
      @open-card="openCard"
    />
    <CardDetailsModal
      v-if="selected"
      :card="selected"
      @close="closeCard"
      @step="openCard"
    />
  </PageShell>
</template>
