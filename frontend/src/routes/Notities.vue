<script setup lang="ts">
import { computed } from 'vue';
import { useRouter } from 'vue-router';

import { useNotedCards } from '../api/hooks';
import { useCardsContent } from '../api/cardContent';
import CardContentError from '../components/cards/CardContentError.vue';
import CardRow from '../components/cards/CardRow.vue';
import { notesCardRowConfig } from '../components/cards/cardListConfig';
import OverzichtShell from '../components/overzicht/OverzichtShell.vue';
import PageShell from '../components/PageShell.vue';
import { OVERVIEW_ICON } from '../lib/cardIcons';
import { messageRoute } from '../lib/messageRoute';
import { isPhone } from '../stores/menuPanel';

const router = useRouter();
const cards = useNotedCards();

const items = computed(() => cards.data.value?.items ?? []);
const cardContent = useCardsContent(computed(() => items.value.map((c) => c.id)));
</script>

<template>
  <PageShell title="Notities">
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
      <template
        v-for="(c, i) in items"
        :key="c.id"
      >
        <nldd-divider v-if="isPhone && i > 0" />
        <CardRow
          :card="c"
          :config="notesCardRowConfig"
          :content="cardContent"
          :on-open="() => router.push(messageRoute('notes', c.id))"
          :pos-in-set="i + 1"
          :set-size="items.length"
        />
      </template>
    </OverzichtShell>
  </PageShell>
</template>
