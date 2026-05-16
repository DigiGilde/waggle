<!--
  Inbox view: home-route main content. Partitions cards into
  sections (Doe nu, Nieuw, Backlog, Wacht op verzending,
  Bubble up, Voltooid) with collapse-state persisted via the shared
  sectionCollapseState store.

  Search auto-expands collapsed sections that have matching cards.
  Keyboard navigation across cards via useCardKeyboardNav.
-->
<script setup lang="ts">
import { computed, h, ref, watch } from 'vue';

import { usePatchCard } from '../../api/hooks';
import { useScheduledPosts } from '../../api/outgoingPosts';
import { useSectionReorder } from '../../composables/useSectionReorder';
import {
  partitionInboxSections,
  INBOX_SECTION_DEFAULTS,
  type InboxSectionKey,
} from '../../lib/inboxSections';
import type { Card, MattermostSourceData, ScheduledPost } from '../../types/api';
import { useSectionCollapseState } from '../../stores/sectionCollapseState';
import { useCardKeyboardNav } from '../../composables/useCardKeyboardNav';
import CardView from '../cards/CardView.vue';
import ProblemsSection from '../scheduling/ProblemsSection.vue';
import QueuedSection from '../scheduling/QueuedSection.vue';
import SearchRow from '../topnav/SearchRow.vue';
import SortableSection from '../sections/SortableSection.vue';

const props = defineProps<{
  cards: Card[];
  /** Extra cards (e.g. reading-list) used only for queued-row context
   * lookup; they aren't included in section partitioning. */
  contextCards?: Card[];
}>();

const emit = defineEmits<{
  openCard: [id: string];
}>();

const patch = usePatchCard();
const inboxSections = useSectionCollapseState(INBOX_SECTION_DEFAULTS);
const { open } = inboxSections;

const query = ref('');
const preSearchSnapshot = ref<Record<string, boolean> | null>(null);
const bodyRef = ref<HTMLElement | null>(null);

// --- Section partitioning ---

function cardMatchesQuery(card: Card, q: string): boolean {
  if (!q) return true;
  const needle = q.toLowerCase();
  const sd = card.source_data as MattermostSourceData;
  return [
    sd.message ?? '',
    sd.author_display_name ?? '',
    sd.author_username ?? '',
    sd.channel_name ?? '',
    sd.channel_display_name ?? '',
    sd.team_name ?? '',
  ].some((s) => s.toLowerCase().includes(needle));
}

const sections = computed(() => {
  const filtered = query.value ? props.cards.filter((c) => cardMatchesQuery(c, query.value)) : props.cards;
  return partitionInboxSections(filtered, Date.now());
});

// --- Scheduled posts ---

const scheduled = useScheduledPosts('all');

function partitionScheduled(items: ScheduledPost[]): {
  pending: ScheduledPost[];
  problems: ScheduledPost[];
} {
  const pending: ScheduledPost[] = [];
  const problems: ScheduledPost[] = [];
  for (const p of items) {
    if (p.state === 'scheduled' || p.state === 'sending') {
      pending.push(p);
    } else if (p.state === 'failed') {
      problems.push(p);
    } else if (p.state === 'cancelled' && p.cancellation_reason !== 'cancelled_by_user') {
      // Door de gebruiker geannuleerde rijen zijn geen "probleem" - hij
      // wist wat hij deed. Ze verdwijnen daarom uit de UI; ze blijven wel
      // in de DB tot "Wis afgehandelde" of de 30d safety-cap ze opruimt.
      // Cancelled door thread_changed / token_expired / mm_failure horen
      // wel in Verzendproblemen.
      problems.push(p);
    }
    // 'sent' en gebruiker-geannuleerde rijen worden in de focus-view niet getoond.
  }
  return { pending, problems };
}

const pendingPostsComputed = computed(() => partitionScheduled(scheduled.data.value?.items ?? []).pending);
const problemPostsComputed = computed(() => partitionScheduled(scheduled.data.value?.items ?? []).problems);

// Lookup includes both section-cards and context-only cards (reading-list)
// so QueuedRow can render channel/author/snippet for scheduled posts that
// were composed from a reading-list card.
const cardsById = computed(() => {
  const m = new Map<string, Card>();
  for (const c of props.cards) m.set(c.id, c);
  for (const c of (props.contextCards ?? [])) m.set(c.id, c);
  return m;
});

// --- Search: snapshot open-state when search starts; restore on clear ---

// Snapshot open state when search starts; restore when search clears.
watch(query, (q) => {
  if (q) {
    if (!preSearchSnapshot.value) {
      preSearchSnapshot.value = { ...open };
    }
  } else if (preSearchSnapshot.value) {
    inboxSections.setAll(preSearchSnapshot.value);
    preSearchSnapshot.value = null;
  }
});

// Search auto-expand: when the query has hits in a collapsed section, open it.
const matchedPending = computed(() => {
  if (!query.value) return pendingPostsComputed.value;
  const needle = query.value.toLowerCase();
  return pendingPostsComputed.value.filter((p) => p.content.toLowerCase().includes(needle));
});

watch([query, sections, matchedPending] as const, ([q]) => {
  if (!q) return;
  const map: Array<[InboxSectionKey, Card[] | ScheduledPost[]]> = [
    ['doe-nu', sections.value.doeNu],
    ['wacht-op-verzending', matchedPending.value],
    ['nieuw', sections.value.nieuw],
    ['backlog', sections.value.backlog],
    ['bubble-up', sections.value.bubbleUp],
    ['voltooid', sections.value.voltooid],
  ];
  for (const [key, arr] of map) {
    if (arr.length > 0 && !open[key]) {
      inboxSections.set(key, true);
    }
  }
});

// --- Keyboard navigation ---

const { updateGetGroups } = useCardKeyboardNav({
  containerRef: bodyRef,
  getGroups: () => [
    { cardIds: open['doe-nu'] ? sections.value.doeNu.map((c) => c.id) : [] },
    { cardIds: open.nieuw ? sections.value.nieuw.map((c) => c.id) : [] },
    { cardIds: open.backlog ? sections.value.backlog.map((c) => c.id) : [] },
    { cardIds: open['bubble-up'] ? sections.value.bubbleUp.map((c) => c.id) : [] },
    { cardIds: open.voltooid ? sections.value.voltooid.map((c) => c.id) : [] },
  ],
});

// Keep getGroups up to date when sections/open state changes.
watch([sections, open] as const, () => {
  updateGetGroups(() => [
    { cardIds: open['doe-nu'] ? sections.value.doeNu.map((c) => c.id) : [] },
    { cardIds: open.nieuw ? sections.value.nieuw.map((c) => c.id) : [] },
    { cardIds: open.backlog ? sections.value.backlog.map((c) => c.id) : [] },
    { cardIds: open['bubble-up'] ? sections.value.bubbleUp.map((c) => c.id) : [] },
    { cardIds: open.voltooid ? sections.value.voltooid.map((c) => c.id) : [] },
  ]);
});

// --- Drag-drop reordering ---

const handleReorder = useSectionReorder(patch);

// --- Card renderer (function-as-prop for SortableSection) ---

function renderCard(id: string, posInSet: number, setSize: number) {
  const card = props.cards.find((c) => c.id === id);
  if (!card) return null;
  return h(CardView, {
    card,
    onClick: () => emit('openCard', id),
    posInSet,
    setSize,
  });
}
</script>

<template>
  <div :class="$style.page">
    <SearchRow
      :value="query"
      :on-change="(v: string) => { query = v; }"
      placeholder="Zoek op bericht, auteur, kanaal..."
      label="Zoeken in inbox"
    />

    <div :class="$style.body" ref="bodyRef">
      <ProblemsSection
        :posts="problemPostsComputed"
        :cards-by-id="cardsById"
        @open-card="emit('openCard', $event)"
      />

      <SortableSection
        section-id="doe-nu"
        label="Doe nu"
        :count="sections.doeNu.length"
        :open="open['doe-nu']"
        :on-toggle="() => inboxSections.toggle('doe-nu')"
        :sortable="true"
        :card-ids="sections.doeNu.map((c) => c.id)"
        :render-item="renderCard"
        :on-reorder="(e) => handleReorder(sections.doeNu, e)"
        empty-text="Niks dat nu gedaan moet worden."
      >
        <template #icon><nldd-icon name="eye" size="sm" /></template>
      </SortableSection>

      <SortableSection
        section-id="nieuw"
        label="Nieuw"
        :count="sections.nieuw.length"
        :open="open.nieuw"
        :on-toggle="() => inboxSections.toggle('nieuw')"
        :sortable="false"
        :card-ids="sections.nieuw.map((c) => c.id)"
        :render-item="renderCard"
        empty-text="Geen nieuwe kaarten."
      >
        <template #icon><nldd-icon name="sparkles" size="sm" aria-hidden="true" /></template>
      </SortableSection>

      <SortableSection
        section-id="backlog"
        label="Backlog"
        :count="sections.backlog.length"
        :open="open.backlog"
        :on-toggle="() => inboxSections.toggle('backlog')"
        :sortable="true"
        :card-ids="sections.backlog.map((c) => c.id)"
        :render-item="renderCard"
        :on-reorder="(e) => handleReorder(sections.backlog, e)"
        empty-text="Backlog is leeg."
      >
        <template #icon><nldd-icon name="inbox" size="sm" /></template>
      </SortableSection>

      <QueuedSection
        :posts="pendingPostsComputed"
        :cards-by-id="cardsById"
        @open-card="emit('openCard', $event)"
      />

      <SortableSection
        section-id="bubble-up"
        label="Bubble up in de toekomst"
        :count="sections.bubbleUp.length"
        :open="open['bubble-up']"
        :on-toggle="() => inboxSections.toggle('bubble-up')"
        :sortable="false"
        :card-ids="sections.bubbleUp.map((c) => c.id)"
        :render-item="renderCard"
        empty-text="Geen kaarten geparkeerd."
      >
        <template #icon><nldd-icon name="moon" size="sm" /></template>
      </SortableSection>

      <SortableSection
        section-id="voltooid"
        label="Voltooid"
        :count="sections.voltooid.length"
        :open="open.voltooid"
        :on-toggle="() => inboxSections.toggle('voltooid')"
        :sortable="false"
        :card-ids="sections.voltooid.map((c) => c.id)"
        :render-item="renderCard"
        empty-text="Nog niks voltooid."
      >
        <template #icon><nldd-icon name="check-mark" size="sm" /></template>
      </SortableSection>
    </div>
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
</style>
