<script setup lang="ts">
import { defineAsyncComponent } from 'vue';

import { useReadingList } from '../api/hooks';
import { useSelectedCard } from '../composables/useSelectedCard';
import ReadingListView from '../components/readinglist/ReadingListView.vue';
import TopNav from '../components/topnav/TopNav.vue';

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
  <div :class="$style.page">
    <TopNav :show-search="true" />
    <div v-if="isLoading" :class="$style.loading">Items laden...</div>
    <ReadingListView
      v-else
      :cards="data?.items ?? []"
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
.page {
  display: flex;
  flex-direction: column;
  min-height: 100vh;
  min-height: 100svh;
  background: var(--semantics-surfaces-background-color);
}

.loading {
  padding: var(--space-8);
  color: var(--semantics-content-secondary-color);
  text-align: center;
}
</style>
