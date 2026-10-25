<script setup lang="ts">
import { computed, defineAsyncComponent } from 'vue';

import { useNotedCards } from '../api/hooks';
import { useCardsContent } from '../api/cardContent';
import CardContentError from '../components/cards/CardContentError.vue';
import CardRow from '../components/cards/CardRow.vue';
import { notesCardRowConfig } from '../components/cards/cardListConfig';
import OverzichtShell from '../components/overzicht/OverzichtShell.vue';
import PageShell from '../components/PageShell.vue';
import TopNav from '../components/topnav/TopNav.vue';
import { useSelectedCard } from '../composables/useSelectedCard';
import { OVERVIEW_ICON } from '../lib/cardIcons';

// See NogTeDoen.vue: modal is async-loaded so CodeMirror stays out of the
// eagerly-loaded shared chunk.
const CardDetailsModal = defineAsyncComponent(
  () => import('../components/cards/CardDetailsModal.vue'),
);

const cards = useNotedCards();

const items = computed(() => cards.data.value?.items ?? []);
const cardContent = useCardsContent(computed(() => items.value.map((c) => c.id)));

const { selected, open: openCard, close: closeCard } = useSelectedCard(() => items.value);
</script>

<template>
  <PageShell>
    <template #nav>
      <TopNav :show-search="false" />
    </template>
    <OverzichtShell
      title="Notities"
      cards-open-on-enter
      :loading="cards.isLoading.value"
      :error="cards.isError.value"
      :empty="items.length === 0"
      :empty-icon="OVERVIEW_ICON.notes"
      empty-text="Je hebt nog bij geen enkele kaart een notitie gezet."
    >
      <CardContentError :content="cardContent" />
      <CardRow
        v-for="(c, i) in items"
        :key="c.id"
        :card="c"
        :config="notesCardRowConfig"
        :content="cardContent"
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
