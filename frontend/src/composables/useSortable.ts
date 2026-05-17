import { ref, computed, onUnmounted, type Ref, type CSSProperties } from 'vue';

// ---------- Shared aria-live announcer ------------------------------------

/**
 * Announce a message via a global aria-live="polite" region.
 * The element is created once and reused. Components must render
 * <div id="waggle-live" aria-live="polite" aria-atomic="true" style="...">
 * in App.vue; this helper updates its text content.
 */
export function announce(message: string): void {
  const el = document.getElementById('waggle-live');
  if (!el) return;
  // Reset first so identical consecutive messages are re-announced.
  el.textContent = '';
  requestAnimationFrame(() => {
    el.textContent = message;
  });
}

interface UseSortableOptions {
  id: string;
  data?: Record<string, unknown>;
  disabled?: boolean;
}

/**
 * Per-item DnD composable for drag-and-drop sortable items.
 * Uses native pointer events - no React dependency required.
 *
 * The parent SortableSection provides the DnD context (coordinate tracking
 * and drop logic). This composable handles per-item drag state and styling.
 */
export function useSortable(options: UseSortableOptions) {
  const elRef = ref<HTMLElement | null>(null);
  const isDragging = ref(false);
  const transform = ref<{ x: number; y: number } | null>(null);

  const transformStyle = computed<CSSProperties>(() => {
    if (!transform.value) return {};
    return { transform: `translate3d(${transform.value.x}px, ${transform.value.y}px, 0)` };
  });

  const attributes = computed(() => ({
    role: 'listitem',
    // tabindex=0 makes each item focusable when not disabled; inner card
    // articles also carry tabindex=0 but the wrapper being focusable allows
    // arrow-key navigation at the section level.
    tabindex: options.disabled ? -1 : 0,
    'aria-disabled': options.disabled || false,
  }));

  const listeners = {
    pointerdown: (_e: PointerEvent) => {
      if (options.disabled) return;
      // Drag initiation is handled at the SortableSection level via
      // the drag-handle zone. Per-item we just expose the elRef.
    },
    keydown: (_e: KeyboardEvent) => {
      // Per-item keydown is intentionally a no-op; section reordering is
      // keyboard-driven at the SortableSection level.
      if (options.disabled) return;
    },
  };

  function setDragging(active: boolean): void {
    isDragging.value = active;
    if (!active) transform.value = null;
  }

  function setTransform(t: { x: number; y: number } | null): void {
    transform.value = t;
  }

  onUnmounted(() => {
    isDragging.value = false;
    transform.value = null;
  });

  return {
    elRef,
    isDragging,
    transform,
    transformStyle,
    attributes,
    listeners,
    setDragging,
    setTransform,
    id: options.id,
  };
}

export type UseSortableReturn = ReturnType<typeof useSortable>;

// ---------- DnD context for SortableSection --------------------------------

export interface DragState {
  activeId: string | null;
  overId: string | null;
  dropPosition: 'before' | 'after' | null;
  startY: number;
  currentY: number;
  currentX?: number;
  pointerId: number;
}

// Keyboard grab state for SortableSection.
export interface KeyboardGrabState {
  activeId: string;
  // A snapshot of the order when grab started, for Esc-cancel restoration.
  originalOrder: string[];
  currentOrder: string[];
}

/**
 * Coordinate-level drag context for a single SortableSection.
 * Tracks pointer position, determines active/over IDs, fires callbacks.
 * Also handles keyboard-initiated grab mode (Space/Enter + arrows + drop/cancel).
 */
export function useSectionDnd(options: {
  getOrder: () => string[];
  onReorder: (event: {
    activeId: string;
    overId: string;
    dropPosition: 'before' | 'after';
  }) => void;
  onOrderChange: (newOrder: string[]) => void;
  disabled?: Ref<boolean>;
}) {
  const drag = ref<DragState | null>(null);
  const activeId = computed(() => drag.value?.activeId ?? null);

  // Keyboard grab mode (separate from pointer drag).
  const keyGrab = ref<KeyboardGrabState | null>(null);
  const keyGrabbedId = computed(() => keyGrab.value?.activeId ?? null);

  function getElementId(el: Element | null): string | null {
    if (!el) return null;
    const item = el.closest('[data-sortable-id]');
    return item?.getAttribute('data-sortable-id') ?? null;
  }

  function getOverInfo(clientY: number, container: HTMLElement): { overId: string | null; dropPosition: 'before' | 'after' | null } {
    const order = options.getOrder();
    for (const id of order) {
      const el = container.querySelector(`[data-sortable-id="${id}"]`);
      if (!el) continue;
      const rect = el.getBoundingClientRect();
      const midY = rect.top + rect.height / 2;
      if (clientY < midY) return { overId: id, dropPosition: 'before' };
    }
    const lastId = order[order.length - 1] ?? null;
    return { overId: lastId, dropPosition: lastId !== null ? 'after' : null };
  }

  function onPointerDown(e: PointerEvent, container: HTMLElement): void {
    if (options.disabled?.value) return;
    const id = getElementId(e.target as Element);
    if (!id) return;

    // Touch: long-press arms; a scroll-flick past TOUCH_TOLERANCE before
    // LONG_PRESS_MS cancels it. Never setPointerCapture - iOS hijacks scroll.
    const isTouch = e.pointerType === 'touch';
    const LONG_PRESS_MS = 250;
    const TOUCH_TOLERANCE = 8;
    let armed = !isTouch;
    let longPressTimer: ReturnType<typeof setTimeout> | null = null;

    drag.value = {
      activeId: null, // will be set after activation
      overId: null,
      dropPosition: null,
      startY: e.clientY,
      currentY: e.clientY,
      pointerId: e.pointerId,
    };
    const candidateId = id;
    const startX = e.clientX;
    const startY = e.clientY;

    // Block native scroll only while a drag is active (no-op before arming).
    function onTouchMove(ev: TouchEvent): void {
      if (drag.value?.activeId) ev.preventDefault();
    }

    // Suppress text-selection while a drag candidate/active drag exists.
    function onSelectStart(ev: Event): void {
      if (drag.value) ev.preventDefault();
    }
    document.addEventListener('selectstart', onSelectStart);
    window.getSelection?.()?.removeAllRanges();

    function teardown(): void {
      if (longPressTimer !== null) {
        clearTimeout(longPressTimer);
        longPressTimer = null;
      }
      document.removeEventListener('pointermove', onMove);
      document.removeEventListener('pointerup', onUp);
      document.removeEventListener('pointercancel', onUp);
      document.removeEventListener('touchmove', onTouchMove);
      document.removeEventListener('selectstart', onSelectStart);
    }

    if (isTouch) {
      document.addEventListener('touchmove', onTouchMove, { passive: false });
      longPressTimer = setTimeout(() => {
        longPressTimer = null;
        if (!drag.value) return;
        armed = true;
        drag.value = { ...drag.value, activeId: candidateId, currentX: startX };
      }, LONG_PRESS_MS);
    }

    function onMove(ev: PointerEvent): void {
      if (ev.pointerId !== drag.value?.pointerId) return;
      const dy = Math.abs(ev.clientY - startY);

      if (!armed) {
        const dx = Math.abs(ev.clientX - startX);
        if (Math.hypot(dx, dy) > TOUCH_TOLERANCE) {
          drag.value = null;
          teardown();
        }
        return;
      }

      if (drag.value && !drag.value.activeId && dy >= 4) {
        drag.value = { ...drag.value, activeId: candidateId, currentX: ev.clientX };
      }
      if (!drag.value?.activeId) return;
      const overInfo = getOverInfo(ev.clientY, container);
      drag.value = { ...drag.value, currentY: ev.clientY, currentX: ev.clientX, overId: overInfo.overId, dropPosition: overInfo.dropPosition };
    }

    function onUp(ev: PointerEvent): void {
      if (ev.pointerId !== drag.value?.pointerId) return;
      const { activeId: aId, overId: oId, dropPosition: dropPos } = drag.value ?? {};
      drag.value = null;
      teardown();
      if (aId && oId && aId !== oId) {
        const order = options.getOrder();
        const fromIdx = order.indexOf(aId);
        const toIdx = order.indexOf(oId);
        if (fromIdx >= 0 && toIdx >= 0) {
          // Translate (overId, dropPosition) into a target index in the
          // ORIGINAL order, then adjust for the splice that removes active
          // at fromIdx (everything after fromIdx shifts down by 1).
          // Without this adjustment the visual drop-indicator (above/below
          // the over-card) and the actual landing position diverge by one
          // slot when dragging downward.
          const originalTargetIdx = dropPos === 'after' ? toIdx + 1 : toIdx;
          const adjustedIdx =
            fromIdx < originalTargetIdx ? originalTargetIdx - 1 : originalTargetIdx;
          const next = [...order];
          next.splice(fromIdx, 1);
          next.splice(adjustedIdx, 0, aId);
          options.onOrderChange(next);
          options.onReorder({
            activeId: aId,
            overId: oId,
            dropPosition: dropPos ?? 'before',
          });
        }
      }
    }

    document.addEventListener('pointermove', onMove);
    document.addEventListener('pointerup', onUp);
    document.addEventListener('pointercancel', onUp);
  }

  function cancel(): void {
    drag.value = null;
  }

  /**
   * Handle keyboard events on a sortable list item (identified by data-sortable-id).
   * Call this from the @keydown handler on each list item element.
   *
   * Space: enter grab mode (if not grabbed) or drop (if grabbed).
   * Note: Enter is intentionally NOT a grab-key here because cards in
   * Focus / ReadingList use Enter to open the CardDetailsModal. Use Space
   * for keyboard reorder, Enter for activate.
   * ArrowUp/ArrowDown: move up/down in grab mode.
   * Escape: cancel and restore original order.
   */
  function onKeyDown(e: KeyboardEvent, itemId: string): void {
    if (options.disabled?.value) return;

    const { key } = e;
    const isGrabKey = key === ' ';
    const isMoveKey = key === 'ArrowUp' || key === 'ArrowDown';
    const isCancelKey = key === 'Escape';

    if (!isGrabKey && !isMoveKey && !isCancelKey) return;

    // Prevent default scroll / form-submit behavior for all handled keys.
    e.preventDefault();
    e.stopPropagation();

    if (isCancelKey) {
      if (!keyGrab.value) return;
      // Restore original order.
      const orig = keyGrab.value.originalOrder;
      keyGrab.value = null;
      options.onOrderChange(orig);
      announce('Verplaatsing geannuleerd');
      return;
    }

    if (isGrabKey && !keyGrab.value) {
      // Enter grab mode.
      const order = options.getOrder();
      keyGrab.value = {
        activeId: itemId,
        originalOrder: [...order],
        currentOrder: [...order],
      };
      const pos = order.indexOf(itemId) + 1;
      announce(
        `Kaart opgepakt, gebruik pijltjestoetsen om te verplaatsen, Space om los te laten, Esc om te annuleren. Huidige positie: ${pos} van ${order.length}`,
      );
      return;
    }

    if (isGrabKey && keyGrab.value && keyGrab.value.activeId === itemId) {
      // Drop at current position - fire reorder callback with new position.
      const { currentOrder, originalOrder } = keyGrab.value;
      const fromOrigIdx = originalOrder.indexOf(itemId);
      const toIdx = currentOrder.indexOf(itemId);
      // Keyboard-grab uses the card directly above (or below if at top) as
      // the over-target; we landed at toIdx so we always sit AFTER that
      // neighbor in the result.
      const overId = toIdx > 0 ? currentOrder[toIdx - 1] : (currentOrder[1] ?? itemId);
      const dropPosition: 'before' | 'after' = toIdx > 0 ? 'after' : 'before';
      keyGrab.value = null;

      if (fromOrigIdx !== toIdx) {
        options.onOrderChange(currentOrder);
        options.onReorder({ activeId: itemId, overId, dropPosition });
      }
      const finalPos = toIdx + 1;
      announce(`Kaart geplaatst op positie ${finalPos} van ${currentOrder.length}`);
      return;
    }

    if (isMoveKey && keyGrab.value && keyGrab.value.activeId === itemId) {
      const order = keyGrab.value.currentOrder;
      const idx = order.indexOf(itemId);
      const delta = key === 'ArrowDown' ? 1 : -1;
      const newIdx = idx + delta;
      if (newIdx < 0 || newIdx >= order.length) return;

      // Swap in the current order.
      const next = [...order];
      next.splice(idx, 1);
      next.splice(newIdx, 0, itemId);
      keyGrab.value = { ...keyGrab.value, currentOrder: next };
      options.onOrderChange(next);
      announce(`Verplaatst naar positie ${newIdx + 1} van ${next.length}`);
    }
  }

  const overId = computed(() => drag.value?.overId ?? null);
  const dropPosition = computed<'before' | 'after' | null>(() => drag.value?.dropPosition ?? null);

  return { drag, activeId, overId, dropPosition, onPointerDown, cancel, keyGrab, keyGrabbedId, onKeyDown };
}
