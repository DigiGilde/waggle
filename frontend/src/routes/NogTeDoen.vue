<script setup lang="ts">
import { computed, defineAsyncComponent, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { useQueryClient } from '@tanstack/vue-query';

import { useAccounts, useCards, useMe, useReadingList } from '../api/hooks';
import { useCardsContent } from '../api/cardContent';
import { prefetchMentionsForCards } from '../api/mentions';
import { useSelectedCard } from '../composables/useSelectedCard';
import { useHint } from '../composables/useHint';
import EmptyState from '../components/cards/EmptyState.vue';
import CardListView from '../components/cards/CardListView.vue';
import CategoryPanes from '../components/cards/CategoryPanes.vue';
import RetentionIntroBanner from '../components/RetentionIntroBanner.vue';
import SearchButton from '../components/cards/SearchButton.vue';
import SkipTourButton from '../components/hints/SkipTourButton.vue';
import { nogTeDoenCardListConfig, sectionBySlug } from '../components/cards/cardListConfig';
import { TRACK_ICON } from '../lib/cardIcons';
import { ONBOARDING_CARD_ID, buildOnboardingCard } from '../lib/onboardingCard';
import { mainScroller } from '../lib/scrollport';

// Lazy-load the modal: defers CodeMirror and the rest of the composer stack
// until the user actually opens a card. Trims about half of the
// initial-paint JS for both NogTeDoen and ReadingList routes.
const CardDetailsModal = defineAsyncComponent(
  () => import('../components/cards/CardDetailsModal.vue'),
);

const route = useRoute();
const category = computed(() => sectionBySlug(nogTeDoenCardListConfig, route.params.category));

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

const { selected, open: openCard, close: closeCard } = useSelectedCard(() => [
  ...listCards.value,
  ...(readingList.data.value?.items ?? []),
]);

const tour = useHint('hint.inbox-tour.v1');
// 1=section, 2=card actions, 3=open card, 4-7 inside the card modal.
const LAST_STEP = 7;
const tourStep = ref(1);

// A coach-mark is anchored to a live element, so anything that mounts above it
// afterwards drags the open bubble down with it. The banners App.vue renders
// above the router view hang off /me and /accounts, so hold the tour until both
// have settled; the retention banner lands with the settings query that
// `tour.active` already waits for.
const layersSettled = computed(() => !me.isPending.value && !accounts.isPending.value);

// It explains the sections, so it waits while the page shows just one.
const tourRunning = computed(
  () => tour.active.value && hasCards.value && layersSettled.value && !category.value,
);
const sectionHintActive = computed(() => tourRunning.value && tourStep.value === 1);
const actionsHintActive = computed(() => tourRunning.value && tourStep.value === 2);
const rowHintActive = computed(() => tourRunning.value && tourStep.value === 3);

// The tour points at a card of its own, so it never opens someone's real conversation
// and "Doe nu" is never empty while it explains sections.
const onboardingCard = computed(() => buildOnboardingCard(new Date()));
const listCards = computed(() => {
  const real = cards.data.value?.items ?? [];
  return tourRunning.value ? [onboardingCard.value, ...real] : real;
});

// Real completed total for the Voltooid header: the server caps the returned
// completed cards, so the loaded count plateaus. `total` = active + completed
// and every active card is loaded, so subtracting the loaded active count
// leaves the true completed total.
const completedTotal = computed(() => {
  const list = cards.data.value;
  if (!list) return undefined;
  const activeLoaded = list.items.filter((c) => c.completed_at === null).length;
  return list.total - activeLoaded;
});

// Steps 4-7 live inside the card, 1-3 in the list, so the tour has to follow the
// user across that line: open a card of your own on step 2 and there is nothing
// left to see, while the skip button says a tour is still running.
let ending = false;
watch(selected, (card) => {
  if (!tourRunning.value || ending) return;
  if (card && tourStep.value < 4) tourStep.value = 4;
  else if (!card && tourStep.value >= 4) tourStep.value = 3;
});

// Back leaves the card too, as it does when it leads to another page. The step
// before the card is where the tour goes on. At once: the demo card goes from
// the list with the tour, and an open card that is not in it gets fetched.
watch(category, () => {
  closeCard();
  if (tourStep.value >= 4) tourStep.value = 3;
}, { flush: 'sync' });

// Completing scrolls you back to the top; skipping leaves the page where it is.
// Either way the demo card and its modal go away.
function endTour(scrollUp: boolean) {
  ending = true;
  if (selected.value) closeCard();
  tour.dismiss();
  if (!scrollUp) return;
  // Closing a coach-mark hands focus back to its control and the browser scrolls that
  // into view, so drop the focus first and scroll after.
  setTimeout(() => {
    (document.activeElement as HTMLElement | null)?.blur();
    mainScroller().scrollTo({ top: 0, behavior: 'smooth' });
  }, 50);
}

function advance() {
  if (tourStep.value >= LAST_STEP) return endTour(true);
  tourStep.value += 1;
  // Step 4 lives inside the card, so open it on the tour's behalf.
  if (tourStep.value === 4) openCard(ONBOARDING_CARD_ID);
}

function onStepClose() {
  if (tourRunning.value) advance();
}
</script>

<template>
  <CategoryPanes
    title="Nog te doen"
    :icon="TRACK_ICON.todo"
    :config="nogTeDoenCardListConfig"
    :category="category"
    :cards="cards.data.value?.items"
    :completed-total="completedTotal"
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
      :cards="listCards"
      :completed-total="completedTotal"
      :context-cards="readingList.data.value?.items ?? []"
      :content="cardContent"
      :config="nogTeDoenCardListConfig"
      :category="category"
      :section-hint-active="sectionHintActive"
      :actions-hint-active="actionsHintActive"
      :row-hint-active="rowHintActive"
      @open-card="openCard"
      @section-hint-close="onStepClose"
      @actions-hint-close="onStepClose"
      @row-hint-close="onStepClose"
    />
    <CardDetailsModal
      v-if="selected"
      :card="selected"
      :tour-step="tourRunning ? tourStep : undefined"
      @close="closeCard"
      @tour-close="onStepClose"
      @step="openCard"
    />
    <SkipTourButton
      v-if="tourRunning"
      @skip="endTour(false)"
    />
  </CategoryPanes>
</template>
