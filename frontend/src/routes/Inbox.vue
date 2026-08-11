<script setup lang="ts">
import { computed, defineAsyncComponent, ref, watch } from 'vue';
import { useQueryClient } from '@tanstack/vue-query';

import { useAccounts, useCards, useReadingList } from '../api/hooks';
import { prefetchMentionsForCards } from '../api/mentions';
import { useSelectedCard } from '../composables/useSelectedCard';
import { useHint } from '../composables/useHint';
import EmptyState from '../components/cards/EmptyState.vue';
import CardListView from '../components/cards/CardListView.vue';
import PageShell from '../components/PageShell.vue';
import RetentionIntroBanner from '../components/RetentionIntroBanner.vue';
import TopNav from '../components/topnav/TopNav.vue';
import SkipTourButton from '../components/hints/SkipTourButton.vue';
import { inboxCardListConfig } from '../components/cards/cardListConfig';
import { ONBOARDING_CARD_ID, buildOnboardingCard } from '../lib/onboardingCard';

// Lazy-load the modal: defers Tiptap, ProseMirror, and the rest of the
// composer stack until the user actually opens a card. Trims about half
// of the initial-paint JS for both Inbox and ReadingList routes.
const CardDetailsModal = defineAsyncComponent(
  () => import('../components/cards/CardDetailsModal.vue'),
);

const cards = useCards();
// Reading-list cards aren't sectioned in the focus-view, but their data is
// needed so ProblemsSection can show context (channel/author/snippet) for
// failed posts that originate from a reading-list card.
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
  ...listCards.value,
  ...(readingList.data.value?.items ?? []),
]);

const tour = useHint('hint.inbox-tour.v1');
// 1=menu, 2=section, 3=card actions, 4=open card, 5-8 inside the card modal.
// 'menuWait' bridges step 1->2: opening the menu fires completed, but step 2 waits
// for the menu to close so its coach-mark never lands behind the open menu.
const LAST_STEP = 8;
const tourStep = ref(1);
const menuWait = ref(false);

const tourRunning = computed(() => tour.active.value && hasCards.value);
const menuHintActive = computed(() => tourRunning.value && tourStep.value === 1 && !menuWait.value);
const sectionHintActive = computed(() => tourRunning.value && tourStep.value === 2);
const actionsHintActive = computed(() => tourRunning.value && tourStep.value === 3);
const rowHintActive = computed(() => tourRunning.value && tourStep.value === 4);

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

// Completing scrolls you back to the top; skipping leaves the page where it is.
// Either way the demo card and its modal go away.
function endTour(scrollUp: boolean) {
  if (selected.value) closeCard();
  tour.dismiss();
  if (!scrollUp) return;
  // Closing a coach-mark hands focus back to its control and the browser scrolls that
  // into view, so drop the focus first and scroll after.
  setTimeout(() => {
    (document.activeElement as HTMLElement | null)?.blur();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, 50);
}

function advance() {
  if (tourStep.value >= LAST_STEP) return endTour(true);
  tourStep.value += 1;
  // Step 5 lives inside the card, so open it on the tour's behalf.
  if (tourStep.value === 5) openCard(ONBOARDING_CARD_ID);
}

function onMenuHintClose(reason: string) {
  if (reason === 'ignored') return endTour(false);
  if (reason === 'completed') { menuWait.value = true; return; } // wait for menuClosed
  advance(); // dismissed (X) -> straight to step 2
}

function onMenuClosed() {
  if (menuWait.value) { menuWait.value = false; advance(); }
}

function onStepClose(reason: string) {
  if (reason === 'ignored') return endTour(false);
  advance();
}
</script>

<template>
  <PageShell>
    <template #nav>
      <TopNav
        :show-search="!cards.isLoading.value && hasCards"
        :hint-active="menuHintActive"
        @hint-close="onMenuHintClose"
        @menu-closed="onMenuClosed"
      />
    </template>
    <SkipTourButton v-if="tourRunning" @skip="endTour(false)" />
    <RetentionIntroBanner />
    <div v-if="cards.isLoading.value" :class="$style.loading">Items laden...</div>
    <EmptyState v-else-if="!hasCards && !mmConnected" />
    <CardListView
      v-else
      :cards="listCards"
      :completed-total="completedTotal"
      :context-cards="readingList.data.value?.items ?? []"
      :config="inboxCardListConfig"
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
  </PageShell>
</template>

<style module>
.loading {
  padding: var(--primitives-space-32);
  color: var(--semantics-content-secondary-color);
  text-align: center;
}
</style>
