<script setup lang="ts">
import { computed, ref, watch, type VNodeChild } from 'vue';

// Stable identity: an inline `:is="() => renderItem()"` remounts every
// card on each drag move, and iOS Safari then loses scroll position.
const ItemSlot = (p: { node: unknown }) => p.node as VNodeChild;

import { useSectionDnd } from '../../composables/useSortable';
import Hint from '../hints/Hint.vue';

export interface SortableSectionProps {
  sectionId: string;
  label: string;
  icon?: unknown; // VNode / component - rendered via slot instead
  count: number;
  open: boolean;
  onToggle: () => void;
  /** When true, enable DnD with verticalListSortingStrategy. */
  sortable: boolean;
  /** Ordered list of card IDs - drives the sort order. */
  cardIds: string[];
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

const props = defineProps<SortableSectionProps>();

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

watch(
  () => props.cardIds,
  (next) => {
    if (sameOrder(next, lastWritten)) return;
    order.value = [...next];
    lastWritten = [...next];
  },
);

const containerRef = ref<HTMLElement | null>(null);

const dnd = useSectionDnd({
  getOrder: () => order.value,
  onReorder: (event) => {
    props.onReorder?.(event);
  },
  onOrderChange: (newOrder) => {
    order.value = newOrder;
    lastWritten = [...newOrder];
  },
});

function handlePointerDown(e: PointerEvent): void {
  if (!props.sortable || !containerRef.value) return;
  dnd.onPointerDown(e, containerRef.value);
}

function handleKeyDown(e: KeyboardEvent): void {
  if (!props.sortable) return;
  // Find which item the keydown originates from.
  const target = e.target as Element | null;
  const item = target?.closest('[data-sortable-id]');
  const id = item?.getAttribute('data-sortable-id');
  if (!id) return;
  dnd.onKeyDown(e, id);
}
</script>

<template>
  <section :class="$style.section" role="region" :aria-label="label">
    <div :class="$style.header">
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
          <nldd-icon v-if="open" name="chevron-down-small" :class="$style.caret" size="16" aria-hidden="true" />
          <nldd-icon v-else name="chevron-right-small" :class="$style.caret" size="16" aria-hidden="true" />
          <!-- icon slot -->
          <slot name="icon" />
          <span :class="$style.label">{{ label }}</span>
        </button>
      </Hint>
      <span :class="$style.count">{{ count }}</span>
    </div>
    <ul
      v-if="open"
      ref="containerRef"
      :id="bodyId"
      :class="[$style.list, dnd.activeId.value ? $style.dragging : '']"
      @pointerdown="handlePointerDown"
      @keydown="handleKeyDown"
    >
      <li v-if="order.length === 0 && emptyText" :class="$style.empty">
        {{ emptyText }}
      </li>
      <li
        v-for="(id, idx) in order"
        :key="id"
        :data-sortable-id="id"
        :data-card-id="id"
        :class="[
          dnd.keyGrabbedId.value === id ? $style.keyGrabbed : '',
          dnd.overId.value === id && dnd.activeId.value !== id && dnd.dropPosition.value === 'before'
            ? $style.dropBefore
            : '',
          dnd.overId.value === id && dnd.activeId.value !== id && dnd.dropPosition.value === 'after'
            ? $style.dropAfter
            : '',
          dnd.activeId.value === id ? $style.isDragging : '',
        ]"
      >
        <ItemSlot :node="renderItem(id, idx + 1, order.length)" />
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

.toggle:focus-visible {
  outline: 2px solid var(--color-focus);
  outline-offset: 2px;
}

.caret {
  color: var(--semantics-content-secondary-color);
  flex-shrink: 0;
}

.label {
  min-width: 0;
}

.count {
  color: var(--semantics-content-secondary-color);
  font-size: var(--primitives-font-size-70);
  padding: var(--primitives-space-4) var(--primitives-space-8);
  background: var(--semantics-surfaces-base-background-color);
  border-radius: var(--primitives-corner-radius-full);
  font-variant-numeric: tabular-nums;
}

.list {
  list-style: none;
  margin: 0;
  padding: var(--primitives-space-4) 0 0 0;
  display: flex;
  flex-direction: column;
  gap: var(--primitives-space-8);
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

/* Visual indicator when a card is in keyboard-grab mode. */
.keyGrabbed {
  outline: 2px dashed var(--semantics-links-color);
  outline-offset: 2px;
  border-radius: var(--primitives-corner-radius-sm);
  transform: scale(1.01);
  transition: transform var(--primitives-transition-duration-fast) var(--primitives-transition-easing-default);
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
