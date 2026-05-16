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
      // Arrow-key reordering placeholder - full impl in T46 KanbanBoard.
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

// ---------- Board-level DnD (cross-column + sub-piles) ---------------------

/**
 * Identifier for any drop-zone on the board.
 * - `card:<id>`           - a card slot (intra-column reorder, or cross-column over-card)
 * - `column:<status>`     - a column header (drop on empty space at the top of column)
 * - `blocked:<status>`    - the "Geblokkeerd" sub-pile drop-zone of <status>
 */
export type BoardDropTargetId = string;

export interface BoardDragState {
  activeId: string;
  pointerId: number;
  startX: number;
  startY: number;
  currentX: number;
  currentY: number;
  overId: BoardDropTargetId | null;
  dropPosition: 'before' | 'after' | null;
}

/**
 * Board-wide DnD context. Tracks pointer + over-target across columns. Unlike
 * useSectionDnd this does not own the order: the parent applies the drop via
 * patchCard.mutate (which optimistic-updates the React-Query cache), and a
 * board-local `localOrder` mirror handles the within-column instant-DOM
 * sync that mirrors the original React/dnd-kit behaviour.
 *
 * Drop-target detection scans elements with `[data-drop-target]` attributes
 * inside the board container. Multiple kinds: `card`, `column`, `blocked`.
 *
 * Activation threshold is 4px (matches dnd-kit default + the SortableSection
 * implementation), so an accidental click does not start a drag.
 */
export function useBoardDnd(options: {
  onDrop: (event: { activeId: string; overId: BoardDropTargetId | null }) => void;
  disabled?: Ref<boolean>;
}) {
  const drag = ref<BoardDragState | null>(null);
  const activeId = computed(() => drag.value?.activeId ?? null);
  const overId = computed(() => drag.value?.overId ?? null);
  // Global pointer offset (used for the floating drag overlay).
  const pointer = computed(() => {
    if (!drag.value) return null;
    return { x: drag.value.currentX, y: drag.value.currentY };
  });

  function findActiveCardId(target: Element | null): string | null {
    if (!target) return null;
    const el = target.closest('[data-card-id]');
    return el?.getAttribute('data-card-id') ?? null;
  }

  function findDropTarget(clientX: number, clientY: number, container: HTMLElement): { overId: BoardDropTargetId | null; dropPosition: 'before' | 'after' | null } {
    // Walk all drop-zones inside the container and pick the first one whose
    // bounding rect covers the pointer. Specific zones (card / blocked sub-pile)
    // declare data-drop-target before more general ones (column-header). With
    // CSS-grid layout zones do not overlap, so a single hit is enough; if
    // multiple match we prefer the deepest one in the DOM (= most specific).
    const els = container.querySelectorAll<HTMLElement>('[data-drop-target]');
    let bestId: string | null = null;
    let bestEl: HTMLElement | null = null;
    let bestDepth = -1;
    for (const el of Array.from(els)) {
      const rect = el.getBoundingClientRect();
      if (clientX < rect.left || clientX > rect.right) continue;
      if (clientY < rect.top || clientY > rect.bottom) continue;
      // Depth = number of ancestors. Higher = more specific.
      let depth = 0;
      let node: HTMLElement | null = el;
      while (node && node !== container) {
        depth += 1;
        node = node.parentElement;
      }
      if (depth > bestDepth) {
        bestDepth = depth;
        bestId = el.getAttribute('data-drop-target');
        bestEl = el;
      }
    }
    // Compute drop position for card targets based on pointer vs midpoint.
    let dropPosition: 'before' | 'after' | null = null;
    if (bestId && bestId.startsWith('card:') && bestEl) {
      const rect = bestEl.getBoundingClientRect();
      const midY = rect.top + rect.height / 2;
      dropPosition = clientY < midY ? 'before' : 'after';
    }
    return { overId: bestId, dropPosition };
  }

  function onPointerDown(e: PointerEvent, container: HTMLElement): void {
    if (options.disabled?.value) return;
    // Ignore non-primary pointer (right-click etc).
    if (e.button !== 0) return;
    // Skip drag-start if the pointer landed on an interactive child (button,
    // anchor, input). These have their own click handlers and should not
    // initiate a drag of the parent card.
    const target = e.target as Element | null;
    if (target && target.closest('button, a, input, textarea, select, [role="menu"]')) {
      // Exception: the card's outer article/wrapper is the actual drag handle.
      // It might match `button` via role; we DON'T want to skip in that case.
      const el = target.closest('button, a, input, textarea, select, [role="menu"]');
      if (el && !el.hasAttribute('data-card-id')) return;
    }
    const id = findActiveCardId(target);
    if (!id) return;
    const safeId: string = id;

    const pointerId = e.pointerId;
    const startX = e.clientX;
    const startY = e.clientY;
    let started = false;

    function onMove(ev: PointerEvent): void {
      if (ev.pointerId !== pointerId) return;
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (!started) {
        if (Math.hypot(dx, dy) < 4) return;
        started = true;
        const initTarget = findDropTarget(ev.clientX, ev.clientY, container);
        drag.value = {
          activeId: safeId,
          pointerId,
          startX,
          startY,
          currentX: ev.clientX,
          currentY: ev.clientY,
          overId: initTarget.overId,
          dropPosition: initTarget.dropPosition,
        };
        // Lock pointer so move/up keep firing even if cursor leaves the source card.
        const sourceEl = container.querySelector<HTMLElement>(`[data-card-id="${CSS.escape(safeId)}"]`);
        try {
          sourceEl?.setPointerCapture(pointerId);
        } catch {
          // setPointerCapture can throw on detached elements; safe to ignore.
        }
        return;
      }
      // Active drag: update pointer + overId.
      ev.preventDefault();
      const moveTarget = findDropTarget(ev.clientX, ev.clientY, container);
      drag.value = {
        ...drag.value!,
        currentX: ev.clientX,
        currentY: ev.clientY,
        overId: moveTarget.overId,
        dropPosition: moveTarget.dropPosition,
      };
    }

    function onUp(ev: PointerEvent): void {
      if (ev.pointerId !== pointerId) return;
      cleanup();
      if (!started) return;
      const finalOver = drag.value?.overId ?? null;
      const activeIdSnap = drag.value?.activeId ?? null;
      drag.value = null;
      if (activeIdSnap) {
        options.onDrop({ activeId: activeIdSnap, overId: finalOver });
      }
    }

    function onCancel(): void {
      cleanup();
      drag.value = null;
    }

    function cleanup(): void {
      document.removeEventListener('pointermove', onMove);
      document.removeEventListener('pointerup', onUp);
      document.removeEventListener('pointercancel', onCancel);
    }

    document.addEventListener('pointermove', onMove, { passive: false });
    document.addEventListener('pointerup', onUp);
    document.addEventListener('pointercancel', onCancel);
  }

  function cancel(): void {
    drag.value = null;
  }

  // ---------- Keyboard grab state for board ----------------------------------
  //
  // Board keyboard DnD uses a separate state from pointer drag.
  // - Space/Enter on a card: enter grab mode. Announce and highlight.
  // - ArrowUp/ArrowDown: move within the current column.
  // - ArrowLeft/ArrowRight: move to adjacent column (Backlog->Doe nu->Voltooid).
  // - Space/Enter while grabbed: drop - fire onDrop.
  // - Escape: cancel - no drop fired.

  interface BoardKeyGrab {
    activeId: string;
    // Ordered column IDs so we can resolve left/right movement.
    columnOrder: string[];
    // Current column the card is logically in (status string).
    currentColumn: string;
    // Position within current column's card list (for announce only).
    posInColumn: number;
    // Total cards in current column (for announce).
    totalInColumn: number;
  }

  const keyGrab = ref<BoardKeyGrab | null>(null);
  const keyGrabbedId = computed(() => keyGrab.value?.activeId ?? null);

  /**
   * Called by the board's keydown handler on its container element.
   * The event target must be within a [data-card-id] element.
   * `getColumnCards` returns ordered card IDs for a given stage.
   * `columnOrder` is the ordered list of stage keys, e.g. ['backlog','doe-nu','voltooid'].
   */
  function onKeyDown(
    e: KeyboardEvent,
    cardId: string,
    columnOrder: string[],
    currentColumn: string,
    getColumnCards: (col: string) => string[],
  ): void {
    if (options.disabled?.value) return;

    const { key } = e;
    // Space-only for grab/drop; Enter is reserved for opening the card modal.
    const isGrabKey = key === ' ';
    const isVertical = key === 'ArrowUp' || key === 'ArrowDown';
    const isHorizontal = key === 'ArrowLeft' || key === 'ArrowRight';
    const isCancelKey = key === 'Escape';

    if (!isGrabKey && !isVertical && !isHorizontal && !isCancelKey) return;

    if (isCancelKey) {
      if (!keyGrab.value || keyGrab.value.activeId !== cardId) return;
      keyGrab.value = null;
      announce('Verplaatsing geannuleerd');
      e.preventDefault();
      e.stopPropagation();
      return;
    }

    if (isGrabKey && !keyGrab.value) {
      // Enter grab mode.
      const cards = getColumnCards(currentColumn);
      const pos = cards.indexOf(cardId) + 1;
      keyGrab.value = {
        activeId: cardId,
        columnOrder,
        currentColumn,
        posInColumn: pos,
        totalInColumn: cards.length,
      };
      announce(
        `Kaart opgepakt, gebruik pijltjestoetsen om te verplaatsen, Space om los te laten, Esc om te annuleren. Huidige positie: ${pos} van ${cards.length}`,
      );
      e.preventDefault();
      e.stopPropagation();
      return;
    }

    if (isGrabKey && keyGrab.value && keyGrab.value.activeId === cardId) {
      // Drop: fire onDrop with current logical target as overId.
      const { currentColumn: col, posInColumn: pos, totalInColumn: total } = keyGrab.value;
      keyGrab.value = null;

      // Build an overId: position within column -> card:id or column:status.
      const cards = getColumnCards(col);
      const targetCardId = cards[pos - 1];
      const overId = targetCardId
        ? (targetCardId === cardId ? `card:${targetCardId}` : `card:${targetCardId}`)
        : `column:${col}`;

      options.onDrop({ activeId: cardId, overId });
      announce(`Kaart geplaatst op positie ${pos} van ${total}`);
      e.preventDefault();
      e.stopPropagation();
      return;
    }

    if ((isVertical || isHorizontal) && keyGrab.value && keyGrab.value.activeId === cardId) {
      const grab = keyGrab.value;

      if (isVertical) {
        const delta = key === 'ArrowDown' ? 1 : -1;
        const cards = getColumnCards(grab.currentColumn);
        const newPos = grab.posInColumn + delta;
        if (newPos < 1 || newPos > cards.length) {
          e.preventDefault();
          e.stopPropagation();
          return;
        }
        keyGrab.value = { ...grab, posInColumn: newPos };
        announce(`Verplaatst naar positie ${newPos} van ${cards.length}`);
      } else {
        // Horizontal: move to adjacent column.
        const colIdx = grab.columnOrder.indexOf(grab.currentColumn);
        const delta = key === 'ArrowRight' ? 1 : -1;
        const newColIdx = colIdx + delta;
        if (newColIdx < 0 || newColIdx >= grab.columnOrder.length) {
          e.preventDefault();
          e.stopPropagation();
          return;
        }
        const newCol = grab.columnOrder[newColIdx];
        const newCards = getColumnCards(newCol);
        const newPos = newCards.length > 0 ? 1 : 1;
        keyGrab.value = {
          ...grab,
          currentColumn: newCol,
          posInColumn: newPos,
          totalInColumn: newCards.length,
        };
        announce(`Verplaatst naar kolom ${newCol}, positie ${newPos} van ${Math.max(newCards.length, 1)}`);
      }

      e.preventDefault();
      e.stopPropagation();
    }
  }

  const dropPosition = computed<'before' | 'after' | null>(() => drag.value?.dropPosition ?? null);

  return { drag, activeId, overId, dropPosition, pointer, onPointerDown, cancel, keyGrab, keyGrabbedId, onKeyDown };
}
