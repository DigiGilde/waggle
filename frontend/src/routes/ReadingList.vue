<script setup lang="ts">
import { defineAsyncComponent } from 'vue';

import { useReadingList } from '../api/hooks';
import { useSelectedCard } from '../composables/useSelectedCard';
import CardListView from '../components/cards/CardListView.vue';
import TopNav from '../components/topnav/TopNav.vue';
import { readingListCardListConfig } from '../components/cards/cardListConfig';

// See Inbox.vue: modal is async-loaded so Tiptap/ProseMirror stay out
// of the eagerly-loaded shared chunk.
const CardDetailsModal = defineAsyncComponent(
  () => import('../components/cards/CardDetailsModal.vue'),
);

const { data, isLoading } = useReadingList();
const { selected, open: openCard, close: closeCard } = useSelectedCard(
  () => data.value?.items ?? [],
);
</script>

<template>
  <div class="page-shell">
    <TopNav :show-search="true" />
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
    />
  </div>
</template>

<style module>
.loading {
  padding: var(--space-8);
  color: var(--semantics-content-secondary-color);
  text-align: center;
}
</style>
