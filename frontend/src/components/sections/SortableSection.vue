<!--
  Collapsible section with optional drag-and-drop reordering.
  Uses native pointer events via useSectionDnd (no React-specific dnd-kit).
-->
<script setup lang="ts">
import { computed, ref, useTemplateRef, watch, watchEffect } from 'vue';

import { useSectionDnd } from '../../composables/useSortable';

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
}

const props = defineProps<SortableSectionProps>();

const bodyId = computed(() => `section-body-${props.sectionId}`);

// Local mirror of cardIds for optimistic reorder (same pattern as React version).
// On drop we update synchronously so the DOM position updates in the SAME render.
// The parent re-renders with a fresh cardIds prop a tick later; the watch below reconciles.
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

const overlayRef = useTemplateRef<HTMLDivElement>('overlayRef');

watchEffect(() => {
  const el = overlayRef.value;
  const p = dnd.pointer.value;
  if (!el || !p) return;
  el.style.setProperty('left', `${p.x + 8}px`);
  el.style.setProperty('top', `${p.y + 8}px`);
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
    <button
      type="button"
      :class="$style.toggle"
      :aria-expanded="open"
      :aria-controls="bodyId"
      @click="onToggle"
    >
      <nldd-icon v-if="open" name="chevron-down-small" :class="$style.caret" size="sm" aria-hidden="true" />
      <nldd-icon v-else name="chevron-right-small" :class="$style.caret" size="sm" aria-hidden="true" />
      <!-- icon slot -->
      <slot name="icon" />
      <span :class="$style.label">{{ label }}</span>
      <span :class="$style.count">{{ count }}</span>
    </button>
    <ul
      v-if="open"
      ref="containerRef"
      :id="bodyId"
      :class="$style.list"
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
        <!-- renderItem is a function prop - call it and use v-html-style slot trick -->
        <component :is="() => renderItem(id, idx + 1, order.length)" />
      </li>
    </ul>

    <!-- Drag overlay: floating clone of the active item following the pointer. -->
    <Teleport to="body">
      <div
        v-if="dnd.activeId.value && dnd.pointer.value"
        ref="overlayRef"
        :class="$style.overlay"
        aria-hidden="true"
      >
        <component :is="() => renderItem(dnd.activeId.value!, 1, order.length)" />
      </div>
    </Teleport>
  </section>
</template>

<style module>
.section {
  display: flex;
  flex-direction: column;
  margin-bottom: var(--space-3);
}

.toggle {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-2) 0;
  background: transparent;
  border: 0;
  border-radius: var(--radius-md);
  cursor: pointer;
  font-weight: var(--font-weight-medium);
  color: var(--semantics-content-color);
  text-align: left;
  width: 100%;
}

.toggle:hover {
  background: var(--semantics-surfaces-background-color);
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
  flex: 1;
  min-width: 0;
}

.count {
  color: var(--semantics-content-secondary-color);
  font-size: var(--text-xs);
  padding: var(--space-1) var(--space-2);
  background: var(--semantics-surfaces-background-color);
  border-radius: var(--radius-full);
  font-variant-numeric: tabular-nums;
}

.list {
  list-style: none;
  margin: 0;
  padding: var(--space-1) 0 0 0;
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.empty {
  padding: var(--space-3);
  color: var(--semantics-content-secondary-color);
  font-style: italic;
  font-size: var(--text-sm);
}

.overlay {
  position: fixed;
  pointer-events: none;
  z-index: 9999;
  opacity: 0.85;
  transform: rotate(1.5deg);
  /* Body-teleported clone is not inside the column-constrained <ul>, so we
   * give it an explicit width matching the page-content max-width. Without
   * this, nldd-list-item's `display: block` host either collapses to
   * intrinsic content width (looks broken) or fills the viewport. */
  width: min(640px, calc(100vw - 32px));
}

/* Hide the original item while it is being dragged (clone shown as overlay). */
.isDragging {
  visibility: hidden;
}

/* Visual indicator when a card is in keyboard-grab mode. */
.keyGrabbed {
  outline: 2px dashed var(--semantics-links-color);
  outline-offset: 2px;
  border-radius: var(--radius-md);
  transform: scale(1.01);
  transition: transform var(--transition-fast);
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

/* Center indicator in the 8px gap between items (var(--space-2) = 8px,
   half = 4px, minus half line-height 1.5px = -5.5px from item edge). */
.dropBefore::before { top: calc(var(--space-2) * -0.5 - 1.5px); opacity: 1; }
.dropAfter::after { bottom: calc(var(--space-2) * -0.5 - 1.5px); opacity: 1; }
</style>
