<script setup lang="ts">
import { computed, h, onUnmounted, ref, watch } from 'vue';

import { usePatchCard } from '../../api/hooks';
import type { CardContentLookup } from '../../api/cardContent';
import { useScheduledPosts } from '../../api/outgoingPosts';
import { useCardKeyboardNav } from '../../composables/useCardKeyboardNav';
import { useSectionReorder } from '../../composables/useSectionReorder';
import type { Card } from '../../types/api';
import ProblemsSection from '../scheduling/ProblemsSection.vue';
import SortableSection from '../sections/SortableSection.vue';
import CardContentError from './CardContentError.vue';
import CardRow from './CardRow.vue';
import SearchRow from './SearchRow.vue';
import {
  cardMatchesQuery,
  selectProblemPosts,
  type CardListViewConfig,
  type CardSectionDef,
} from './cardListConfig';

const props = defineProps<{
  cards: Card[];
  /** Extra cards used only for ProblemsSection context lookup (todo only). */
  contextCards?: Card[];
  /** Live message payload for every card on this page (see api/cardContent). */
  content: CardContentLookup;
  config: CardListViewConfig;
  /** The section this page is about. */
  category: CardSectionDef;
  actionsHintActive?: boolean;
  rowHintActive?: boolean;
}>();

const emit = defineEmits<{
  openCard: [id: string];
  actionsHintClose: [reason: string];
  rowHintClose: [reason: string];
}>();
/** What the search narrows the list down to. Kept by the page, for when the reader returns from a message. */
const query = defineModel<string>('query', { required: true });

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

// The field echoes every key at once; the list follows once typing pauses, so a
// word costs one pass over a long list instead of one per letter. SearchRow gets
// the applied term: binding `input` would re-render the whole list per key.
const SEARCH_DEBOUNCE_MS = 150;
const input = ref(query.value);
let applyTimer: ReturnType<typeof setTimeout> | undefined;
watch(input, (v) => {
  clearTimeout(applyTimer);
  if (!v) query.value = '';
  else applyTimer = setTimeout(() => { query.value = v; }, SEARCH_DEBOUNCE_MS);
});
onUnmounted(() => clearTimeout(applyTimer));

// ---------------------------------------------------------------------------
// Section partitioning
// ---------------------------------------------------------------------------

// Every card, matching or not: a search hides rows instead of unmounting them,
// so clearing it does not remount a long list on the keystroke.
const partitionedAll = computed(() => props.config.buildSections(props.cards, Date.now()));

const hiddenIds = computed(() => {
  const q = query.value;
  const hidden = new Set<string>();
  if (!q) return hidden;
  for (const c of props.cards) {
    if (!cardMatchesQuery(c, q, props.content.content(c.id))) hidden.add(c.id);
  }
  return hidden;
});

const partitioned = computed(() => {
  const hidden = hiddenIds.value;
  if (!hidden.size) return partitionedAll.value;
  const visible: Record<string, Card[]> = {};
  for (const [key, cards] of Object.entries(partitionedAll.value)) {
    visible[key] = cards.filter((c) => !hidden.has(c.id));
  }
  return visible;
});

const allCards = computed(() => props.category.pick(partitionedAll.value));
const visibleCards = computed(() => props.category.pick(partitioned.value));
// The tour's steps on a card go with the cards.
const firstCardId = computed(() => visibleCards.value[0]?.id);

// ---------------------------------------------------------------------------
// Scheduled posts
// ---------------------------------------------------------------------------

const scheduled = useScheduledPosts('all');

const cardsById = computed(() => {
  // All of them, not just the ones of this category: a problem shows with its card.
  const m = new Map(props.cards.map((c) => [c.id, c]));
  // Context cards (reading-list items in the todo list) for ProblemsSection lookup.
  for (const c of (props.contextCards ?? [])) m.set(c.id, c);
  return m;
});

const problemPosts = computed(() =>
  selectProblemPosts(
    scheduled.data.value?.items ?? [],
    props.config.scheduledScope,
    cardsById.value,
  ),
);

// ---------------------------------------------------------------------------
// Keyboard navigation
// ---------------------------------------------------------------------------

const bodyRef = ref<HTMLElement | null>(null);
const patch = usePatchCard();

function getGroups() {
  return [{ cardIds: visibleCards.value.map((c) => c.id) }];
}

const { updateGetGroups } = useCardKeyboardNav({
  containerRef: bodyRef,
  getGroups,
});

watch(visibleCards, () => {
  updateGetGroups(getGroups);
});

// ---------------------------------------------------------------------------
// Drag-drop reorder
// ---------------------------------------------------------------------------

const handleReorder = useSectionReorder(patch);

// ---------------------------------------------------------------------------
// Card renderer
// ---------------------------------------------------------------------------

function renderCard(sectionCards: Card[], hideStateTag = false) {
  const byId = new Map(sectionCards.map((c) => [c.id, c]));
  return (id: string, posInSet: number, setSize: number) => {
    const card = byId.get(id);
    if (!card) return null;
    return h(CardRow, {
      card,
      config: props.config.rowConfig,
      content: props.content,
      onOpen: () => emit('openCard', id),
      posInSet,
      setSize,
      hideStateTag,
      hidden: hiddenIds.value.has(id),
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
      :on-change="(v: string) => { input = v; }"
      :placeholder="`Zoek in &quot;${category.label}&quot;...`"
      :label="`Zoeken in &quot;${category.label}&quot;`"
    />

    <div
      ref="bodyRef"
      :class="['page-column', $style.body]"
    >
      <CardContentError :content="content" />

      <!-- The 1000ms hold and the dimming, inert backdrop are the component's own
           defaults, so no timer here. `|| undefined` because NLDD reads booleans
           with hasAttribute, for which the string "false" is true. -->
      <nldd-activity-indicator
        :complete="!content.isLoading || undefined"
        text="Berichten laden"
      >
        <div :class="$style.sections">
          <ProblemsSection
            v-if="category === config.sections[0]"
            :posts="problemPosts"
            :cards-by-id="cardsById"
            :content="content"
            @open-card="emit('openCard', $event)"
          />
          <nldd-inline-dialog
            v-if="config.emptyState && cards.length === 0 && !query"
            :class="$style.empty"
            icon-color="secondary"
            :icon="config.emptyState.icon"
            :text="config.emptyState.text"
            :supporting-text="config.emptyState.supportingText"
          />
          <SortableSection
            v-else
            :key="category.key"
            :label="category.label"
            :sortable="category.sortable"
            :card-ids="allCards.map((c) => c.id)"
            :hidden-ids="hiddenIds"
            :render-item="renderCard(allCards, category.labelNamesState)"
            :on-reorder="category.sortable ? (e) => handleReorder(visibleCards, e) : undefined"
            :empty-text="query ? 'Geen items gevonden voor deze zoekterm.' : category.emptyText"
          />
        </div>
      </nldd-activity-indicator>
    </div>
  </div>
</template>

<style module>
.view {
  display: flex;
  flex-direction: column;
  flex: 1;
}

/* Carries .body's column layout, because the activity indicator now sits
   between the two. */
.sections {
  display: flex;
  flex-direction: column;
  flex: 1;
}

.body {
  flex: 1;
  padding-block: var(--primitives-space-16);
  display: flex;
  flex-direction: column;
}

@media (max-width: 640px) {
  .body { padding-block: var(--primitives-space-12); }
}

@media (max-width: 480px) {
  .body { padding-block: var(--primitives-space-8); }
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
