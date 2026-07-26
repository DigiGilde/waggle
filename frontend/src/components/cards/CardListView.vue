<script setup lang="ts">
import { computed, h, ref, watch } from 'vue';

import { usePatchCard } from '../../api/hooks';
import { useScheduledPosts } from '../../api/outgoingPosts';
import { useCardKeyboardNav } from '../../composables/useCardKeyboardNav';
import { useSectionReorder } from '../../composables/useSectionReorder';
import { useSectionCollapseState } from '../../stores/sectionCollapseState';
import type { Card } from '../../types/api';
import ProblemsSection from '../scheduling/ProblemsSection.vue';
import QueuedSection from '../scheduling/QueuedSection.vue';
import SearchRow from '../topnav/SearchRow.vue';
import SortableSection from '../sections/SortableSection.vue';
import CardRow from './CardRow.vue';
import {
  cardMatchesQuery,
  partitionScheduled,
  type CardListViewConfig,
  type CardSectionDef,
} from './cardListConfig';

const props = defineProps<{
  cards: Card[];
  /** Extra cards used only for QueuedSection context lookup (inbox only). */
  contextCards?: Card[];
  config: CardListViewConfig;
  /** Server-side total for a `countFromTotal` section (e.g. capped Voltooid). */
  completedTotal?: number;
  sectionHintActive?: boolean;
  actionsHintActive?: boolean;
  rowHintActive?: boolean;
}>();

/** Header count: the real server total for a `countFromTotal` section (unless
 *  searching, where only loaded matches are meaningful), else the loaded count. */
function sectionCount(def: CardSectionDef): number {
  if (def.countFromTotal && props.completedTotal != null && !query.value) {
    return props.completedTotal;
  }
  return def.pick(partitioned.value).length;
}

const emit = defineEmits<{
  openCard: [id: string];
  sectionHintClose: [reason: string];
  actionsHintClose: [reason: string];
  rowHintClose: [reason: string];
}>();

// ---------------------------------------------------------------------------
// Collapse state
// ---------------------------------------------------------------------------

const collapseState = useSectionCollapseState(props.config.collapseDefaults);
const { open } = collapseState;

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

const query = ref('');
const preSearchSnapshot = ref<Record<string, boolean> | null>(null);

// Snapshot/restore open state around search - inbox only (searchExpand config).
watch(query, (q) => {
  if (!props.config.searchExpand) return;
  if (q) {
    if (!preSearchSnapshot.value) {
      preSearchSnapshot.value = { ...open };
    }
  } else if (preSearchSnapshot.value) {
    collapseState.setAll(preSearchSnapshot.value);
    preSearchSnapshot.value = null;
  }
});

// ---------------------------------------------------------------------------
// Section partitioning
// ---------------------------------------------------------------------------

const partitioned = computed(() => {
  const filtered = query.value
    ? props.cards.filter((c) => cardMatchesQuery(c, query.value))
    : props.cards;
  return props.config.buildSections(filtered, Date.now());
});

const cardSectionDefs = computed(() =>
  props.config.sections.filter((s): s is CardSectionDef => s.kind === 'cards'),
);

const firstCardSection = computed(() =>
  cardSectionDefs.value.find((d) => d.pick(partitioned.value).length > 0),
);
// Steps 3 and 4 anchor to a real card, so they follow the cards; step 2 explains a
// specific section and stays put even when it is empty.
const hintSectionKey = computed(() => props.config.hintSectionKey ?? firstCardSection.value?.key);
const firstCardId = computed(() => {
  const def = firstCardSection.value;
  return def ? def.pick(partitioned.value)[0]?.id : undefined;
});

// ---------------------------------------------------------------------------
// Scheduled posts
// ---------------------------------------------------------------------------

const scheduled = useScheduledPosts('all');

const cardsById = computed(() => {
  const m = new Map<string, Card>();
  for (const section of cardSectionDefs.value) {
    for (const c of section.pick(partitioned.value)) m.set(c.id, c);
  }
  // Context cards (reading-list items in inbox) for QueuedSection lookup.
  for (const c of (props.contextCards ?? [])) m.set(c.id, c);
  return m;
});

const scheduledPartition = computed(() =>
  partitionScheduled(
    scheduled.data.value?.items ?? [],
    props.config.scheduledScope,
    cardsById.value,
  ),
);

const pendingPosts = computed(() => scheduledPartition.value.pending);
const problemPosts = computed(() => scheduledPartition.value.problems);

// ---------------------------------------------------------------------------
// Search auto-expand (inbox only)
// ---------------------------------------------------------------------------

const matchedPending = computed(() => {
  if (!query.value) return pendingPosts.value;
  const needle = query.value.toLowerCase();
  return pendingPosts.value.filter((p) => p.content.toLowerCase().includes(needle));
});

watch([query, partitioned, matchedPending] as const, ([q]) => {
  if (!props.config.searchExpand || !q) return;
  for (const def of cardSectionDefs.value) {
    const cards = def.pick(partitioned.value);
    if (cards.length > 0 && !open[def.key]) {
      collapseState.set(def.key, true);
    }
  }
  if (matchedPending.value.length > 0 && !open['wacht-op-verzending']) {
    collapseState.set('wacht-op-verzending', true);
  }
});

// ---------------------------------------------------------------------------
// Empty-state gate (reading-list only)
// ---------------------------------------------------------------------------

const isCompletelyEmpty = computed(() => {
  if (!props.config.emptyState) return false;
  return (
    cardSectionDefs.value.every((def) => def.pick(partitioned.value).length === 0)
    && !query.value
  );
});

// ---------------------------------------------------------------------------
// Keyboard navigation
// ---------------------------------------------------------------------------

const bodyRef = ref<HTMLElement | null>(null);
const patch = usePatchCard();

function getGroups() {
  return cardSectionDefs.value
    .filter((def) => open[def.key])
    .map((def) => ({ cardIds: def.pick(partitioned.value).map((c) => c.id) }));
}

const { updateGetGroups } = useCardKeyboardNav({
  containerRef: bodyRef,
  getGroups,
});

watch([partitioned, open] as const, () => {
  updateGetGroups(getGroups);
});

// ---------------------------------------------------------------------------
// Drag-drop reorder
// ---------------------------------------------------------------------------

const handleReorder = useSectionReorder(patch);

// ---------------------------------------------------------------------------
// Card renderer
// ---------------------------------------------------------------------------

function renderCard(sectionCards: Card[]) {
  return (id: string, posInSet: number, setSize: number) => {
    const card = sectionCards.find((c) => c.id === id);
    if (!card) return null;
    return h(CardRow, {
      card,
      config: props.config.rowConfig,
      onOpen: () => emit('openCard', id),
      posInSet,
      setSize,
      actionsHintActive: !!props.actionsHintActive && id === firstCardId.value,
      rowHintActive: !!props.rowHintActive && id === firstCardId.value,
      onActionsHintClose: (reason: string) => emit('actionsHintClose', reason),
      onRowHintClose: (reason: string) => emit('rowHintClose', reason),
    });
  };
}
</script>

<template>
  <div :class="$style.view">
    <SearchRow
      :value="query"
      :on-change="(v: string) => { query = v; }"
      :placeholder="config.searchPlaceholder"
      :label="config.searchLabel"
    />

    <div :class="$style.body" ref="bodyRef">
      <!-- Always-first: problems section -->
      <template v-for="sectionDef in config.sections" :key="sectionDef.kind === 'cards' ? sectionDef.key : sectionDef.kind">
        <template v-if="sectionDef.kind === 'problems'">
          <ProblemsSection
            :posts="problemPosts"
            :cards-by-id="cardsById"
            @open-card="emit('openCard', $event)"
          />
        </template>

        <template v-else-if="sectionDef.kind === 'queued'">
          <QueuedSection
            v-if="sectionDef.mount === 'always' || pendingPosts.length > 0"
            :posts="pendingPosts"
            :cards-by-id="cardsById"
            @open-card="emit('openCard', $event)"
          />
        </template>

        <template v-else-if="sectionDef.kind === 'cards'">
          <!-- Inline empty-state (reading-list only) hides the whole section area -->
          <template v-if="!isCompletelyEmpty">
            <SortableSection
              :section-id="sectionDef.key"
              :label="sectionDef.label"
              :count="sectionCount(sectionDef)"
              :open="open[sectionDef.key]"
              :on-toggle="() => collapseState.toggle(sectionDef.key)"
              :sortable="sectionDef.sortable"
              :card-ids="sectionDef.pick(partitioned).map((c) => c.id)"
              :render-item="renderCard(sectionDef.pick(partitioned))"
              :on-reorder="sectionDef.sortable ? (e) => handleReorder(sectionDef.pick(partitioned), e) : undefined"
              :empty-text="(query && sectionDef.emptyTextSearching) ? sectionDef.emptyTextSearching : sectionDef.emptyText"
              :hint-active="!!sectionHintActive && sectionDef.key === hintSectionKey"
              hint-text="Secties"
              :hint-supporting-text="`Hier groepeer je berichten, zodat je focus kan houden op het werk.\nSleep berichten omhoog als je ze meer urgentie wilt geven.\nSecties kun je in en uitklappen.`"
              @hint-close="emit('sectionHintClose', $event)"
            >
              <template #icon><nldd-icon :name="sectionDef.icon" size="16" /></template>
            </SortableSection>
          </template>
        </template>
      </template>

      <!-- Inline empty state when all card sections are empty (reading-list only) -->
      <nldd-inline-dialog
        v-if="config.emptyState && isCompletelyEmpty"
        :class="$style.empty"
        icon-color="secondary"
        :icon="config.emptyState.icon"
        :text="config.emptyState.text"
        :supporting-text="config.emptyState.supportingText"
      />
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
  padding: var(--primitives-space-16) var(--primitives-space-24);
  width: 100%;
  max-width: var(--content-max-width);
  margin: 0 auto;
  display: flex;
  flex-direction: column;
}

@media (max-width: 700px) {
  .body { padding: var(--primitives-space-12); }
}

@media (max-width: 480px) {
  .body { padding: var(--primitives-space-8); }
}

.empty {
  padding: var(--primitives-space-48);
  /* nldd-inline-dialog caps its body at var(--primitives-area-480) with no
   * public token to steer it. At 480px a 69-character line breaks into 52 + 17,
   * which reads as a stub. Widening the primitive locally is the only lever the
   * component exposes. */
  --primitives-area-480: var(--primitives-area-640);
  /* nldd-inline-dialog sets flex-grow: 1 on its host and centres its content in
   * whatever height it gets. In a page-tall flex column that parks the message
   * halfway down the screen, so hold it to its content height. */
  flex-grow: 0;
}
</style>
