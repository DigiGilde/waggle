<script setup lang="ts">
import { computed, defineAsyncComponent, watch } from 'vue';
import { useQueryClient } from '@tanstack/vue-query';

import { useAccounts, useCards, useReadingList } from '../api/hooks';
import { prefetchMentionsForCards } from '../api/mentions';
import { useSelectedCard } from '../composables/useSelectedCard';
import EmptyState from '../components/cards/EmptyState.vue';
import CardListView from '../components/cards/CardListView.vue';
import TopNav from '../components/topnav/TopNav.vue';
import { inboxCardListConfig } from '../components/cards/cardListConfig';

// Lazy-load the modal: defers Tiptap, ProseMirror, and the rest of the
// composer stack until the user actually opens a card. Trims about half
// of the initial-paint JS for both Inbox and ReadingList routes.
const CardDetailsModal = defineAsyncComponent(
  () => import('../components/cards/CardDetailsModal.vue'),
);

const cards = useCards();
// Reading-list cards aren't sectioned in the focus-view, but their data is
// needed so QueuedSection can show context (channel/author/snippet) for
// scheduled posts that originate from a reading-list card.
const readingList = useReadingList();
const accounts = useAccounts();

// Warm the @-mention cache per channel as soon as the list arrives, so
// rows paint already-resolved (no per-card delay/reflow).
const qc = useQueryClient();
watch(
  () => cards.data.value?.items,
  (items) => {
    if (items && items.length) prefetchMentionsForCards(qc, items);
  },
  { immediate: true },
);

const accountList = computed(() => accounts.data.value?.accounts ?? []);
const mmConnected = computed(() =>
  accountList.value.some((a) => a.provider === 'mattermost' && a.connected),
);
const hasCards = computed(() => (cards.data.value?.items.length ?? 0) > 0);

const { selected, open: openCard, close: closeCard } = useSelectedCard(() => [
  ...(cards.data.value?.items ?? []),
  ...(readingList.data.value?.items ?? []),
]);
</script>

<template>
  <div class="page-shell">
    <TopNav :show-search="!cards.isLoading.value && hasCards" />
    <div v-if="cards.isLoading.value" :class="$style.loading">Items laden...</div>
    <EmptyState v-else-if="!hasCards && !mmConnected" />
    <CardListView
      v-else
      :cards="cards.data.value?.items ?? []"
      :context-cards="readingList.data.value?.items ?? []"
      :config="inboxCardListConfig"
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
