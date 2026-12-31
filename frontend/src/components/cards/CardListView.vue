<script setup lang="ts">
import { computed, h, onUnmounted, ref, watch } from 'vue';

import { usePatchCard } from '../../api/hooks';
import type { CardContentLookup } from '../../api/cardContent';
import { useScheduledPosts } from '../../api/outgoingPosts';
import { useCardKeyboardNav } from '../../composables/useCardKeyboardNav';
import { useSectionReorder } from '../../composables/useSectionReorder';
import { useSectionCollapseState } from '../../stores/sectionCollapseState';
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
  /** Shows only this section, open and without its heading: the page has its name. */
  category?: CardSectionDef;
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

// The field echoes every key at once; the list follows once typing pauses, so a
// word costs one pass over a long list instead of one per letter. SearchRow gets
// the applied term: binding `input` would re-render the whole list per key.
const SEARCH_DEBOUNCE_MS = 150;
const input = ref('');
const query = ref('');
let applyTimer: ReturnType<typeof setTimeout> | undefined;
watch(input, (v) => {
  clearTimeout(applyTimer);
  if (!v) query.value = '';
  else applyTimer = setTimeout(() => { query.value = v; }, SEARCH_DEBOUNCE_MS);
});
onUnmounted(() => clearTimeout(applyTimer));

const preSearchSnapshot = ref<Record<string, boolean> | null>(null);

// Snapshot/restore open state around search - todo only (searchExpand config).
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

// A section the search itself opened collapses again when it is cleared, so
// mounting its hidden rows would only add a mount and unmount per search.
function sectionCardIds(def: CardSectionDef): string[] {
  const openedBySearch = !props.category && !!preSearchSnapshot.value && !preSearchSnapshot.value[def.key];
  return def.pick(openedBySearch ? partitioned.value : partitionedAll.value).map((c) => c.id);
}

const sections = computed(() => (props.category ? [props.category] : props.config.sections));
const cardSectionDefs = computed(() =>
  sections.value.filter((s): s is CardSectionDef => s.kind === 'cards'),
);
function emptyText(def: CardSectionDef): string {
  if (!query.value) return def.emptyText;
  return def.emptyTextSearching ?? (props.category ? 'Geen items gevonden voor deze zoekterm.' : def.emptyText);
}
function isOpen(def: CardSectionDef): boolean {
  return def === props.category || open[def.key];
}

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
// Search auto-expand (todo only)
// ---------------------------------------------------------------------------

watch([query, partitioned, () => props.category] as const, ([q, , category]) => {
  if (!props.config.searchExpand || !q || category) return;
  for (const def of cardSectionDefs.value) {
    const cards = def.pick(partitioned.value);
    if (cards.length > 0 && !open[def.key]) {
      collapseState.set(def.key, true);
    }
  }
});

// ---------------------------------------------------------------------------
// Empty-state gate (reading-list only)
// ---------------------------------------------------------------------------

const isCompletelyEmpty = computed(() => {
  if (!props.config.emptyState) return false;
  return props.cards.length === 0 && !query.value;
});

// ---------------------------------------------------------------------------
// Keyboard navigation
// ---------------------------------------------------------------------------

const bodyRef = ref<HTMLElement | null>(null);
const patch = usePatchCard();

function getGroups() {
  return cardSectionDefs.value
    .filter(isOpen)
    .map((def) => ({ cardIds: def.pick(partitioned.value).map((c) => c.id) }));
}

const { updateGetGroups } = useCardKeyboardNav({
  containerRef: bodyRef,
  getGroups,
});

watch([partitioned, open, cardSectionDefs] as const, () => {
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
      :placeholder="category ? `Zoek in &quot;${category.label}&quot;...` : config.searchPlaceholder"
      :label="category ? `Zoeken in &quot;${category.label}&quot;` : config.searchLabel"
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

          <!-- Always-first: problems section -->
          <template
            v-for="sectionDef in sections"
            :key="sectionDef.kind === 'cards' ? sectionDef.key : sectionDef.kind"
          >
            <template v-if="sectionDef.kind === 'problems'">
              <ProblemsSection
                :posts="problemPosts"
                :cards-by-id="cardsById"
                :content="content"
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
                  :open="isOpen(sectionDef)"
                  :has-heading="sectionDef !== category"
                  :on-toggle="() => collapseState.toggle(sectionDef.key)"
                  :sortable="sectionDef.sortable"
                  :card-ids="sectionCardIds(sectionDef)"
                  :hidden-ids="hiddenIds"
                  :render-item="renderCard(sectionDef.pick(partitionedAll), sectionDef.labelNamesState)"
                  :on-reorder="sectionDef.sortable ? (e) => handleReorder(sectionDef.pick(partitioned), e) : undefined"
                  :empty-text="emptyText(sectionDef)"
                  :hint-active="!!sectionHintActive && sectionDef.key === hintSectionKey"
                  hint-text="Secties"
                  :hint-supporting-text="`Hier groepeer je berichten, zodat je focus kan houden op het werk.\nSleep berichten omhoog als je ze meer urgentie wilt geven.\nSecties kun je in en uitklappen.`"
                  @hint-close="emit('sectionHintClose', $event)"
                >
                  <template #icon><nldd-icon
                    :icon="sectionDef.icon"
                    size="16"
                  /></template>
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
