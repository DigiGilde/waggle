<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useQueryClient } from '@tanstack/vue-query';

import { useAccounts, useCards, useMe, useReadingList } from '../api/hooks';
import { useCardsContent } from '../api/cardContent';
import { prefetchMentionsForCards } from '../api/mentions';
import { useHint } from '../composables/useHint';
import { useStepUp } from '../composables/useStepUp';
import EmptyState from '../components/cards/EmptyState.vue';
import CardListView from '../components/cards/CardListView.vue';
import CardCategories from '../components/cards/CardCategories.vue';
import RetentionIntroBanner from '../components/RetentionIntroBanner.vue';
import SearchButton from '../components/cards/SearchButton.vue';
import SkipTourButton from '../components/hints/SkipTourButton.vue';
import { nogTeDoenCardListConfig, sectionBySlug } from '../components/cards/cardListConfig';
import { messageRoute, openMessageId } from '../lib/messageRoute';
import { ONBOARDING_CARD_ID, buildOnboardingCard } from '../lib/onboardingCard';

const route = useRoute();
const router = useRouter();
const category = computed(() => sectionBySlug(nogTeDoenCardListConfig, route.params.category));
const openId = computed(() => openMessageId(route));
const query = ref('');

function openMessage(id: string): void {
  void router.push(messageRoute('nog-te-doen', id, category.value.slug));
}

const cards = useCards();
// Reading-list cards aren't sectioned in the focus-view, but their data is
// needed so ProblemsSection can show context (channel/author/snippet) for
// failed posts that originate from a reading-list card.
const readingList = useReadingList();
const accounts = useAccounts();
const me = useMe();

// One content query for everything this page renders: the todo cards plus the
// reading-list ones ProblemsSection shows context for.
const cardContent = useCardsContent(computed(() => [
  ...(cards.data.value?.items ?? []),
  ...(readingList.data.value?.items ?? []),
].map((c) => c.id)));

// Warm the @-mention cache per channel once the messages arrive (they carry
// the @-tokens), so rows paint already-resolved (no per-card delay/reflow).
const qc = useQueryClient();
watch(
  [() => cards.data.value?.items, cardContent] as const,
  ([items, lookup]) => {
    if (items && items.length) prefetchMentionsForCards(qc, items, lookup.content);
  },
  { immediate: true },
);

const accountList = computed(() => accounts.data.value?.accounts ?? []);
const mmConnected = computed(() =>
  accountList.value.some((a) => a.provider === 'mattermost' && a.connected),
);
const hasCards = computed(() => (cards.data.value?.items.length ?? 0) > 0);

const tour = useHint('hint.inbox-tour.v1');
// 1=categories, 2=card actions, 3=open card, 4-7 on the page of the card.
const LAST_STEP = 7;
const tourStep = ref(1);

// A coach-mark is anchored to a live element, so anything that mounts above it
// afterwards drags the open bubble down with it. The banners App.vue renders
// above the router view hang off /me and /accounts, so hold the tour until both
// have settled; the retention banner lands with the settings query that
// `tour.active` already waits for.
const layersSettled = computed(() => !me.isPending.value && !accounts.isPending.value);

// Its card is in "Doe nu", so it waits while the page shows another category.
const tourRunning = computed(
  () => tour.active.value && hasCards.value && layersSettled.value
    && category.value === nogTeDoenCardListConfig.sections[0],
);
const categoryHintActive = computed(() => tourRunning.value && tourStep.value === 1);
const actionsHintActive = computed(() => tourRunning.value && tourStep.value === 2);
const rowHintActive = computed(() => tourRunning.value && tourStep.value === 3);

// The tour points at a card of its own, so it never opens someone's real conversation
// and "Doe nu" is never empty while it explains that.
const onboardingCard = computed(() => buildOnboardingCard(new Date()));
const listCards = computed(() => {
  const real = cards.data.value?.items ?? [];
  return tourRunning.value ? [onboardingCard.value, ...real] : real;
});

// Real completed total for Voltooid: the server caps the returned
// completed cards, so the loaded count plateaus. `total` = active + completed
// and every active card is loaded, so subtracting the loaded active count
// leaves the true completed total.
const completedTotal = computed(() => {
  const list = cards.data.value;
  if (!list) return undefined;
  const activeLoaded = list.items.filter((c) => c.completed_at === null).length;
  return list.total - activeLoaded;
});

// Steps 4-7 are on the page of a card, 1-3 in the list, so the tour has to follow
// the user across that line: open a card of your own on step 2 and there is
// nothing left to see, while the skip button says a tour is still running. The
// demo card goes with the tour, also when its page is opened without one.
const stepUp = useStepUp();
watch([openId, tourRunning, tour.isKnown], ([id, running, isKnown]) => {
  if (running) {
    if (id && tourStep.value < 4) tourStep.value = 4;
    else if (!id && tourStep.value >= 4) tourStep.value = 3;
  } else if (id === ONBOARDING_CARD_ID && isKnown && !tour.active.value) {
    stepUp({ name: 'nog-te-doen' });
  }
}, { immediate: true });

function advance() {
  if (tourStep.value >= LAST_STEP) return tour.dismiss();
  tourStep.value += 1;
  // Step 4 is on the page of the card, so open it on the tour's behalf.
  if (tourStep.value === 4) openMessage(ONBOARDING_CARD_ID);
}

function onStepClose() {
  if (tourRunning.value) advance();
}
</script>

<template>
  <CardCategories
    title="Nog te doen"
    :config="nogTeDoenCardListConfig"
    :category="category"
    :cards="cards.data.value && listCards"
    :content="cardContent"
    :query="query"
    :open-id="openId"
    :completed-total="completedTotal"
    :hint-active="categoryHintActive"
    :tour-step="tourRunning ? tourStep : undefined"
    @hint-close="onStepClose"
    @tour-close="onStepClose"
  >
    <template
      v-if="!cards.isLoading.value && hasCards"
      #toolbar
    >
      <SearchButton />
    </template>
    <RetentionIntroBanner />
    <nldd-activity-indicator
      v-if="cards.isLoading.value"
      show-text
      text="Items laden"
    />
    <EmptyState v-else-if="!hasCards && !mmConnected" />
    <CardListView
      v-else
      v-model:query="query"
      :cards="listCards"
      :context-cards="readingList.data.value?.items ?? []"
      :content="cardContent"
      :config="nogTeDoenCardListConfig"
      :category="category"
      :actions-hint-active="actionsHintActive"
      :row-hint-active="rowHintActive"
      @open-card="openMessage"
      @actions-hint-close="onStepClose"
      @row-hint-close="onStepClose"
    />
    <template
      v-if="tourRunning"
      #dock
    >
      <SkipTourButton @skip="tour.dismiss()" />
    </template>
  </CardCategories>
</template>
