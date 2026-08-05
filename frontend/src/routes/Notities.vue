<script setup lang="ts">
import { computed, defineAsyncComponent } from 'vue';

import { useNotedCards } from '../api/hooks';
import CardRow from '../components/cards/CardRow.vue';
import { notesCardRowConfig } from '../components/cards/cardListConfig';
import OverzichtShell from '../components/overzicht/OverzichtShell.vue';
import PageShell from '../components/PageShell.vue';
import TopNav from '../components/topnav/TopNav.vue';
import { useSelectedCard } from '../composables/useSelectedCard';
import { OVERVIEW_ICON } from '../lib/cardIcons';

// See Inbox.vue: modal is async-loaded so Tiptap/ProseMirror stay out
// of the eagerly-loaded shared chunk.
const CardDetailsModal = defineAsyncComponent(
  () => import('../components/cards/CardDetailsModal.vue'),
);

const cards = useNotedCards();

const items = computed(() => cards.data.value?.items ?? []);

const { selected, open: openCard, close: closeCard } = useSelectedCard(() => items.value);
</script>

<template>
  <PageShell>
    <template #nav>
      <TopNav :show-search="false" />
    </template>
    <OverzichtShell
      title="Notities"
      :loading="cards.isLoading.value"
      :error="cards.isError.value"
      :empty="items.length === 0"
      :empty-icon="OVERVIEW_ICON.notes"
      empty-text="Je hebt nog bij geen enkele kaart een notitie gezet."
    >
      <CardRow
        v-for="(c, i) in items"
        :key="c.id"
        :card="c"
        :config="notesCardRowConfig"
        :on-open="() => openCard(c.id)"
        :pos-in-set="i + 1"
        :set-size="items.length"
      />
    </OverzichtShell>
    <CardDetailsModal
      v-if="selected"
      :card="selected"
      :on-close="closeCard"
    />
  </PageShell>
</template>
