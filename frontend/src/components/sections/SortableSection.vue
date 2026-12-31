<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, watch, type VNodeChild } from 'vue';

// Stable identity: an inline `:is="() => renderItem()"` remounts every
// card on each drag move, and iOS Safari then loses scroll position.
const ItemSlot = (p: { node: unknown }) => p.node as VNodeChild;

import { getFocusableWithin } from '../../composables/useCardKeyboardNav';
import { announce, useSectionDnd } from '../../composables/useSortable';
import { shortcutsEnabled } from '../../lib/shortcuts';
import { pageView } from '../../lib/scrollport';
import Hint from '../hints/Hint.vue';

const REORDER_DEBOUNCE_MS = 500;

export interface SortableSectionProps {
  sectionId: string;
  label: string;
  icon?: unknown; // VNode / component - rendered via slot instead
  count: number;
  open: boolean;
  /** False where the page is about this section alone, and has its name as title. */
  hasHeading?: boolean;
  onToggle: () => void;
  /** When true, enable DnD with verticalListSortingStrategy. */
  sortable: boolean;
  /** Ordered list of card IDs - drives the sort order. */
  cardIds: string[];
  /** Cards filtered out by a search: they stay mounted but hidden, so clearing
   *  the search does not remount every row. Moves, positions and the empty
   *  text only count the visible ones. */
  hiddenIds?: ReadonlySet<string>;
  /** Renderer for a single card via renderItem prop (function-as-prop). */
  renderItem: (id: string, posInSet: number, setSize: number) => unknown;
  /** Fired after a successful drag-drop within this section. */
  onReorder?: (event: {
    activeId: string;
    overId: string;
    dropPosition: 'before' | 'after';
  }) => void;
  /** Shown when count=0 and open=true. Skipped when null/undefined. */
  emptyText?: string;
  /** Tour coach-mark on the section header (not the whole section, which is too
   *  tall to anchor a callout to). */
  hintActive?: boolean;
  hintText?: string;
  hintSupportingText?: string;
}

const props = withDefaults(defineProps<SortableSectionProps>(), { hasHeading: true });

const emit = defineEmits<{ hintClose: [reason: string] }>();

const bodyId = computed(() => `section-body-${props.sectionId}`);

// Optimistic local order so a drop updates the DOM in the same render;
// the watch below reconciles the parent's fresh prop a tick later.
const order = ref<string[]>([...props.cardIds]);
let lastWritten: string[] = [...props.cardIds];

function sameOrder(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

const visibleOrder = computed(() => {
  const hidden = props.hiddenIds;
  return hidden?.size ? order.value.filter((id) => !hidden.has(id)) : order.value;
});

const visiblePos = computed(() => new Map(visibleOrder.value.map((id, idx) => [id, idx + 1])));

// A move only reorders the visible cards; hidden ones keep their slots.
function withVisibleOrder(nextVisible: string[]): string[] {
  const hidden = props.hiddenIds;
  if (!hidden?.size) return nextVisible;
  let i = 0;
  return order.value.map((id) => (hidden.has(id) ? id : nextVisible[i++]));
}

const containerRef = ref<HTMLElement | null>(null);

const dnd = useSectionDnd({
  getOrder: () => visibleOrder.value,
  onReorder: (event) => {
    props.onReorder?.(event);
  },
  onOrderChange: (newVisible) => {
    const next = withVisibleOrder(newVisible);
    order.value = next;
    lastWritten = [...next];
  },
});

// Debounced commit: a burst of moves updates the local order immediately
// (for responsiveness) but only PATCHes once, 500ms after the last move.
let pendingCommit: { activeId: string } | null = null;
let commitTimer: ReturnType<typeof setTimeout> | null = null;

watch(
  () => props.cardIds,
  (next) => {
    // A refetch mid-burst still carries the order from before these moves.
    if (pendingCommit) return;
    if (sameOrder(next, lastWritten)) return;
    order.value = [...next];
    lastWritten = [...next];
  },
);

function handlePointerDown(e: PointerEvent): void {
  if (!props.sortable || !containerRef.value) return;
  dnd.onPointerDown(e, containerRef.value);
}

function commitPendingMove(): void {
  if (commitTimer !== null) {
    clearTimeout(commitTimer);
    commitTimer = null;
  }
  if (!pendingCommit) return;
  const { activeId } = pendingCommit;
  pendingCommit = null;
  const current = visibleOrder.value;
  const idx = current.indexOf(activeId);
  if (idx < 0) return;
  // Same neighbour convention as a pointer drop: sit AFTER the card above,
  // or BEFORE the card below when landed at index 0.
  const overId = idx > 0 ? current[idx - 1] : (current[1] ?? activeId);
  const dropPosition: 'before' | 'after' = idx > 0 ? 'after' : 'before';
  props.onReorder?.({ activeId, overId, dropPosition });
}

function scheduleCommit(activeId: string): void {
  // A different card's pending commit must not be dropped by overwriting
  // the single slot below - flush it first, then start a fresh debounce.
  if (pendingCommit && pendingCommit.activeId !== activeId) {
    commitPendingMove();
  }
  pendingCommit = { activeId };
  if (commitTimer !== null) clearTimeout(commitTimer);
  commitTimer = setTimeout(commitPendingMove, REORDER_DEBOUNCE_MS);
}

onUnmounted(() => {
  // A route change mid-burst must not lose the move: flush instead of drop.
  commitPendingMove();
});

function handleKeyDown(e: KeyboardEvent): void {
  if (!props.sortable) return;

  const isArrowMove = (e.key === 'ArrowUp' || e.key === 'ArrowDown') && e.altKey;
  // Option composes a character on macOS (Alt+J -> '∆'), so event.key alone
  // never matches there; event.code reports the physical key regardless of
  // what Option composes, so check both.
  const isUpLetter = e.key === 'k' || e.key === 'K' || e.code === 'KeyK';
  const isDownLetter = e.key === 'j' || e.key === 'J' || e.code === 'KeyJ';
  const isLetterMove = e.altKey && shortcutsEnabled.value && (isUpLetter || isDownLetter);
  if (!isArrowMove && !isLetterMove) return;

  const target = e.target as Element | null;
  const item = target?.closest('[data-sortable-id]');
  const id = item?.getAttribute('data-sortable-id');
  if (!id) return;

  const delta: -1 | 1 = e.key === 'ArrowUp' || isUpLetter ? -1 : 1;
  const focusedBeforeMove = target instanceof HTMLElement && document.activeElement === target ? target : null;
  if (!dnd.moveItem(id, delta)) return;

  e.preventDefault();
  e.stopPropagation();
  const pos = visibleOrder.value.indexOf(id) + 1;
  announce(`Verplaatst naar positie ${pos} van ${visibleOrder.value.length}`);
  scheduleCommit(id);

  void keepCardInViewAfterMove(id, focusedBeforeMove);
}

// Vue's keyed-list patch moves one adjacent node with insertBefore; moving up
// relocates the focused node itself, and Chrome blurs a node on DOM move
// (moving down relocates the OTHER node, so focus survives there by luck).
// Re-focus explicitly so both directions behave the same, and scroll
// explicitly too - it must not depend on focus() happening to trigger it,
// or the direction that keeps focus never scrolls at all.
async function keepCardInViewAfterMove(id: string, previouslyFocused: HTMLElement | null): Promise<void> {
  await nextTick();
  const card = containerRef.value?.querySelector<HTMLElement>(`[data-sortable-id="${CSS.escape(id)}"]`);
  if (!card) return;
  // `nearest` alone is not enough: it does nothing at all once any part of the
  // card is on screen, so a card hanging half off the bottom stays there.
  // Align the clipped edge instead, and leave a fully visible card alone.
  // Measured a frame later: right after nextTick the moved row has not been
  // laid out yet, and a stale box reads as "already visible".
  requestAnimationFrame(() => {
    if (!card.isConnected) return;
    const box = card.getBoundingClientRect();
    const view = pageView(card);
    if (box.top < view.top) card.scrollIntoView({ block: 'start' });
    else if (box.bottom > view.bottom) card.scrollIntoView({ block: 'end' });
  });

  // Only reclaim focus if it was actually lost - never steal it from
  // something the move itself triggered (e.g. a modal).
  if (!previouslyFocused || document.activeElement !== document.body) return;
  const focusables = getFocusableWithin(card);
  const target = focusables.includes(previouslyFocused) ? previouslyFocused : (focusables[0] ?? card);
  target.focus({ preventScroll: true });
}
</script>

<template>
  <section
    :class="$style.section"
    role="region"
    :aria-label="label"
    :aria-describedby="visibleOrder.length ? 'card-open-hint' : undefined"
  >
    <div
      v-if="hasHeading"
      :class="$style.header"
    >
      <Hint
        :active="!!hintActive"
        :text="hintText ?? ''"
        :supporting-text="hintSupportingText"
        placement="top"
        @close="emit('hintClose', $event)"
      >
        <button
          type="button"
          :class="$style.toggle"
          :aria-expanded="open"
          :aria-controls="bodyId"
          @click="onToggle"
        >
          <nldd-icon
            v-if="open"
            icon="chevron-down-small"
            :class="$style.caret"
            size="16"
            aria-hidden="true"
          />
          <nldd-icon
            v-else
            icon="chevron-right-small"
            :class="$style.caret"
            size="16"
            aria-hidden="true"
          />
          <!-- icon slot -->
          <slot name="icon" />
          <span :class="$style.label">{{ label }}</span>
        </button>
      </Hint>
      <span class="section-count">{{ count }}</span>
    </div>
    <ul
      v-if="open"
      :id="bodyId"
      ref="containerRef"
      :class="[$style.list, dnd.activeId.value ? $style.dragging : '']"
      @pointerdown="handlePointerDown"
      @keydown="handleKeyDown"
    >
      <li
        v-if="visibleOrder.length === 0 && emptyText"
        :class="$style.empty"
      >
        {{ emptyText }}
      </li>
      <li
        v-for="id in order"
        :key="id"
        :data-filtered="hiddenIds?.has(id) || undefined"
        :data-sortable-id="id"
        :data-card-id="id"
        :class="[
          dnd.overId.value === id && dnd.activeId.value !== id && dnd.dropPosition.value === 'before'
            ? $style.dropBefore
            : '',
          dnd.overId.value === id && dnd.activeId.value !== id && dnd.dropPosition.value === 'after'
            ? $style.dropAfter
            : '',
          dnd.activeId.value === id ? $style.isDragging : '',
        ]"
      >
        <ItemSlot :node="renderItem(id, visiblePos.get(id) ?? 0, visibleOrder.length)" />
      </li>
    </ul>
  </section>
</template>

<style module>
.section {
  display: flex;
  flex-direction: column;
  margin-bottom: var(--primitives-space-12);
}

/* The toggle is only as wide as its label, so the tour's coach-mark arrow lands on
   the section name instead of the middle of an empty row. */
.header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--primitives-space-8);
}

.toggle {
  display: flex;
  align-items: center;
  gap: var(--primitives-space-8);
  padding: var(--primitives-space-8) 0;
  background: transparent;
  border: 0;
  border-radius: var(--primitives-corner-radius-sm);
  cursor: pointer;
  font-weight: var(--primitives-font-weight-body-medium);
  color: var(--semantics-content-color);
  text-align: left;
}

.toggle:hover {
  background: var(--semantics-surfaces-base-background-color);
}

.caret {
  color: var(--semantics-content-secondary-color);
  flex-shrink: 0;
}

.label {
  min-width: 0;
}

.list {
  list-style: none;
  margin: 0;
  padding: var(--primitives-space-4) 0 0 0;
  display: flex;
  flex-direction: column;
  gap: var(--primitives-space-8);
}

/* Keyboard moves scroll a card back into view; land it a little inside the
   edge rather than flush against it, and clear of the sticky search row at
   the top. */
.list > li {
  scroll-margin-block: var(--primitives-space-64) var(--primitives-space-16);
}

/* Not display: none - that tears down and rebuilds the layout tree of every
   card a search hides or shows, which measured 5x slower on a long list. */
.list > li[data-filtered] {
  content-visibility: hidden;
  visibility: hidden;
  position: absolute;
}

/* No text-selection of cards under an active drag. */
.dragging {
  user-select: none;
  -webkit-user-select: none;
  -webkit-touch-callout: none;
  cursor: grabbing;
}

.empty {
  padding: var(--primitives-space-12);
  color: var(--semantics-content-secondary-color);
  font-style: italic;
}

/* In-flow transform-lift only: a position:fixed/Teleport overlay made
 * iOS Safari jump the document. */
.isDragging {
  position: relative;
  z-index: 2;
  opacity: 0.9;
  transform: scale(1.02);
  box-shadow: var(--semantics-overlays-box-shadow);
  cursor: grabbing;
}

/* Drop position indicator: solid line above or below the target item. */
.dropBefore,
.dropAfter {
  position: relative;
}

.dropBefore::before,
.dropAfter::after {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  height: 3px;
  border-radius: 2px;
  background: var(--semantics-links-color);
  opacity: 0;
  pointer-events: none;
  transition: opacity 0.1s ease;
}

/* Center indicator in the 8px gap between items (var(--primitives-space-8) = 8px,
   half = 4px, minus half line-height 1.5px = -5.5px from item edge). */
.dropBefore::before { top: calc(var(--primitives-space-8) * -0.5 - 1.5px); opacity: 1; }
.dropAfter::after { bottom: calc(var(--primitives-space-8) * -0.5 - 1.5px); opacity: 1; }
</style>
