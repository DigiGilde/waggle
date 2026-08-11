<script setup lang="ts">
import { defineAsyncComponent, watch } from 'vue';
import { useQueryClient } from '@tanstack/vue-query';

import { useReadingList } from '../api/hooks';
import { prefetchMentionsForCards } from '../api/mentions';
import { useSelectedCard } from '../composables/useSelectedCard';
import CardListView from '../components/cards/CardListView.vue';
import PageShell from '../components/PageShell.vue';
import RetentionIntroBanner from '../components/RetentionIntroBanner.vue';
import TopNav from '../components/topnav/TopNav.vue';
import { readingListCardListConfig } from '../components/cards/cardListConfig';

// See Inbox.vue: modal is async-loaded so Tiptap/ProseMirror stay out
// of the eagerly-loaded shared chunk.
const CardDetailsModal = defineAsyncComponent(
  () => import('../components/cards/CardDetailsModal.vue'),
);

const { data, isLoading } = useReadingList();

// Warm the @-mention cache per channel when the list arrives, so rows
// paint already-resolved (no per-card delay/reflow).
const qc = useQueryClient();
watch(
  () => data.value?.items,
  (items) => {
    if (items && items.length) prefetchMentionsForCards(qc, items);
  },
  { immediate: true },
);

const { selected, open: openCard, close: closeCard } = useSelectedCard(
  () => data.value?.items ?? [],
);
</script>

<template>
  <PageShell>
    <template #nav>
      <TopNav :show-search="true" />
    </template>
    <RetentionIntroBanner />
    <div v-if="isLoading" :class="$style.loading">Items laden...</div>
    <CardListView
      v-else
      :cards="data?.items ?? []"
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

<style module>
.loading {
  padding: var(--primitives-space-32);
  color: var(--semantics-content-secondary-color);
  text-align: center;
}
</style>
