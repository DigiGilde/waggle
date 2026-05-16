<script setup lang="ts">
import { computed, defineAsyncComponent } from 'vue';

import { useAccounts, useCards, useReadingList } from '../api/hooks';
import { useSelectedCard } from '../composables/useSelectedCard';
import EmptyState from '../components/cards/EmptyState.vue';
import InboxView from '../components/inbox/InboxView.vue';
import TopNav from '../components/topnav/TopNav.vue';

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
  <div :class="$style.page">
    <TopNav :show-search="!cards.isLoading.value && hasCards" />
    <div v-if="cards.isLoading.value" :class="$style.loading">Items laden...</div>
    <EmptyState v-else-if="!hasCards && !mmConnected" />
    <InboxView
      v-else
      :cards="cards.data.value?.items ?? []"
      :context-cards="readingList.data.value?.items ?? []"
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
