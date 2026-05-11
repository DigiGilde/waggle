<!--
  Leeslijst view: route's main content. Splits cards into Nog te lezen,
  Bubble up, en Gelezen secties; collapse-state via de gedeelde
  sectionCollapseState store. Eigen Wacht-op-verzending sectie verschijnt
  via QueuedSection wanneer er pending scheduled-posts uit reading-list-
  kaarten zijn.
-->
<script setup lang="ts">
import { computed, h, ref, watch } from 'vue';

import { usePatchCard } from '../../api/hooks';
import { useScheduledPosts } from '../../api/outgoingPosts';
import { useCardKeyboardNav } from '../../composables/useCardKeyboardNav';
import { useSectionReorder } from '../../composables/useSectionReorder';
import type { Card, ScheduledPost } from '../../types/api';
import { useSectionCollapseState } from '../../stores/sectionCollapseState';
import ProblemsSection from '../scheduling/ProblemsSection.vue';
import QueuedSection from '../scheduling/QueuedSection.vue';
import SearchRow from '../topnav/SearchRow.vue';
import SortableSection from '../sections/SortableSection.vue';
import ReadingListRow from '../../routes/ReadingListRow.vue';

const props = defineProps<{
  cards: Card[];
}>();

const emit = defineEmits<{
  openCard: [id: string];
}>();

function cardMatchesQuery(card: Card, q: string): boolean {
  if (!q) return true;
  const needle = q.toLowerCase();
  const sd = card.source_data as { message?: string; author_display_name?: string; author_username?: string; channel_name?: string; channel_display_name?: string; team_name?: string };
  return [
    sd.message ?? '',
    sd.author_display_name ?? '',
    sd.author_username ?? '',
    sd.channel_name ?? '',
    sd.channel_display_name ?? '',
    sd.team_name ?? '',
  ].some((s) => s.toLowerCase().includes(needle));
}

const patch = usePatchCard();
const query = ref('');
const bodyRef = ref<HTMLElement | null>(null);

const collapseState = useSectionCollapseState({
  'leeslijst-ongelezen': true,
  'leeslijst-bubble': false,
  'leeslijst-gelezen': false,
});
const { open } = collapseState;

const sections = computed(() => {
  const filtered = query.value ? props.cards.filter((c) => cardMatchesQuery(c, query.value)) : props.cards;
  const now = Date.now();
  const isBubbled = (c: Card) =>
    c.bubble_up_at ? new Date(c.bubble_up_at).getTime() > now : false;
  const unreadList = filtered.filter((c) => !isBubbled(c) && c.completed_at === null);
  unreadList.sort((a, b) => b.position - a.position);
  return {
    unread: unreadList,
    bubble: filtered.filter((c) => isBubbled(c)),
    read: filtered.filter((c) => !isBubbled(c) && c.completed_at !== null),
  };
});

const scheduled = useScheduledPosts('all');
const cardsById = computed(() => new Map(props.cards.map((c) => [c.id, c])));

const pendingPosts = computed(() => {
  const items = scheduled.data.value?.items ?? [];
  return items.filter(
    (p) => cardsById.value.has(p.card_id) && (p.state === 'scheduled' || p.state === 'sending'),
  );
});

const problemPosts = computed(() => {
  const items = scheduled.data.value?.items ?? [];
  const out: ScheduledPost[] = [];
  for (const p of items) {
    if (!cardsById.value.has(p.card_id)) continue;
    if (p.state === 'failed') {
      out.push(p);
    } else if (p.state === 'cancelled' && p.cancellation_reason !== 'cancelled_by_user') {
      out.push(p);
    }
  }
  return out;
});

const { updateGetGroups } = useCardKeyboardNav({
  containerRef: bodyRef,
  getGroups: () => [
    { cardIds: open['leeslijst-ongelezen'] ? sections.value.unread.map((c) => c.id) : [] },
    { cardIds: open['leeslijst-bubble'] ? sections.value.bubble.map((c) => c.id) : [] },
    { cardIds: open['leeslijst-gelezen'] ? sections.value.read.map((c) => c.id) : [] },
  ],
});

watch([sections, open] as const, () => {
  updateGetGroups(() => [
    { cardIds: open['leeslijst-ongelezen'] ? sections.value.unread.map((c) => c.id) : [] },
    { cardIds: open['leeslijst-bubble'] ? sections.value.bubble.map((c) => c.id) : [] },
    { cardIds: open['leeslijst-gelezen'] ? sections.value.read.map((c) => c.id) : [] },
  ]);
});

const handleReorder = useSectionReorder(patch);

// True wanneer er niks te tonen valt: geen cards, geen actieve query.
// Tijdens zoeken laten we de secties wel zien zodat de zoek-empty-state
// per sectie zichtbaar blijft.
const isCompletelyEmpty = computed(() =>
  sections.value.unread.length === 0 &&
  sections.value.bubble.length === 0 &&
  sections.value.read.length === 0 &&
  !query.value
);

function renderCard(id: string, posInSet: number, setSize: number) {
  const card =
    sections.value.unread.find((c) => c.id === id)
    ?? sections.value.bubble.find((c) => c.id === id)
    ?? sections.value.read.find((c) => c.id === id);
  if (!card) return null;
  return h(ReadingListRow, {
    card,
    onOpen: () => emit('openCard', id),
    posInSet,
    setSize,
  });
}
</script>

<template>
  <div :class="$style.view">
    <SearchRow
      :value="query"
      :on-change="(v: string) => { query = v; }"
      placeholder="Zoek in je leeslijst..."
      label="Zoeken in leeslijst"
    />

    <div :class="$style.body" ref="bodyRef">
      <ProblemsSection
        :posts="problemPosts"
        :cards-by-id="cardsById"
        @open-card="(id: string) => emit('openCard', id)"
      />

      <div
        v-if="sections.unread.length === 0 && sections.bubble.length === 0 && sections.read.length === 0 && !query"
        :class="$style.empty"
      >
        <nldd-icon name="rectangle-stack" size="2xl" />
        <p>
          Nog niks in je leeslijst. Gebruik de Leeslijst-knop op een kaart om 'm hierheen te
          verplaatsen.
        </p>
      </div>

      <template v-if="!isCompletelyEmpty">
        <SortableSection
          section-id="leeslijst-ongelezen"
          label="Nog te lezen"
          :count="sections.unread.length"
          :open="open['leeslijst-ongelezen']"
          :on-toggle="() => collapseState.toggle('leeslijst-ongelezen')"
          :sortable="true"
          :card-ids="sections.unread.map((c) => c.id)"
          :render-item="renderCard"
          :on-reorder="(e) => handleReorder(sections.unread, e)"
          :empty-text="query ? 'Geen items gevonden voor deze zoekterm.' : 'Niks te lezen.'"
        >
          <template #icon><nldd-icon name="rectangle-stack" size="sm" /></template>
        </SortableSection>

        <QueuedSection
          v-if="pendingPosts.length > 0"
          :posts="pendingPosts"
          :cards-by-id="cardsById"
          @open-card="(id: string) => emit('openCard', id)"
        />

        <SortableSection
          section-id="leeslijst-bubble"
          label="Bubble up in de toekomst"
          :count="sections.bubble.length"
          :open="open['leeslijst-bubble']"
          :on-toggle="() => collapseState.toggle('leeslijst-bubble')"
          :sortable="false"
          :card-ids="sections.bubble.map((c) => c.id)"
          :render-item="renderCard"
          empty-text="Geen kaarten in de wacht."
        >
          <template #icon><nldd-icon name="moon" size="sm" /></template>
        </SortableSection>

        <SortableSection
          section-id="leeslijst-gelezen"
          label="Gelezen"
          :count="sections.read.length"
          :open="open['leeslijst-gelezen']"
          :on-toggle="() => collapseState.toggle('leeslijst-gelezen')"
          :sortable="false"
          :card-ids="sections.read.map((c) => c.id)"
          :render-item="renderCard"
          empty-text="Niks gelezen."
        >
          <template #icon><nldd-icon name="check-mark" size="sm" /></template>
        </SortableSection>
      </template>
    </div>
  </div>
</template>

<style module>
.view {
  display: flex;
  flex-direction: column;
  flex: 1;
}

.body {
  flex: 1;
  padding: var(--space-4) var(--space-6);
  max-width: 60rem;
  width: 100%;
  margin: 0 auto;
  display: flex;
  flex-direction: column;
}

@media (max-width: 700px) {
  .body { padding: var(--space-3); }
}

@media (max-width: 480px) {
  .body { padding: var(--space-2); }
}

.empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-3);
  padding: var(--space-12);
  color: var(--semantics-content-secondary-color);
  text-align: center;
}
</style>
