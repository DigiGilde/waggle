import { onMounted, onUnmounted, type Ref } from 'vue';

import { isEditableTarget } from '../lib/editableTarget';
import { shortcutsEnabled } from '../lib/shortcuts';

// Selector for all "really" interactive elements within a card.
// tabindex=-1 is intentionally excluded (not in Tab order). Disabled inputs
// are also excluded (browser skips them).
// NB: every selector excludes `tabindex="-1"` so elements that have been
// pulled out of the Tab order on purpose are skipped here too (e.g. the
// rowHeaderMain button in the reading list, which exists only for mouse
// clicks because Enter-on-row already opens the modal).
const FOCUSABLE_SELECTOR = [
  'a[href]:not([tabindex="-1"])',
  'button:not([disabled]):not([tabindex="-1"])',
  'input:not([disabled]):not([type="hidden"]):not([tabindex="-1"])',
  'select:not([disabled]):not([tabindex="-1"])',
  'textarea:not([disabled]):not([tabindex="-1"])',
  // A custom element is not matched by the light-DOM selectors above, but it is
  // a tab stop: focus retargets to the host and focus() delegates inward.
  'nldd-button:not([disabled])',
  'nldd-icon-button:not([disabled])',
  'nldd-toggle-button:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

/**
 * Return one "card" container in the DOM. A card is an element that matches
 * `cardSelector` (e.g. `[data-card-id]`). Walks up from target.
 */
function findAncestorCard(target: EventTarget | null, cardSelector: string): HTMLElement | null {
  if (!(target instanceof HTMLElement)) return null;
  return target.closest<HTMLElement>(cardSelector);
}

// The one currently-mounted card list, so the document-level j/k cold-start
// entry point (lib/shortcuts.ts) can reach it. Only one CardListView is ever
// mounted at a time.
let activeNav: {
  containerRef: Ref<HTMLElement | null>;
  getGroups: () => CardNavGroup[];
  cardAttr: string;
} | null = null;

/**
 * Cold-start entry point for j/k, called from the document-wide shortcut
 * dispatcher when no card has focus yet (the container's own listener never
 * sees such a keydown, since it isn't inside the container). Returns false -
 * "not applicable" - when a card already has focus, so the container's
 * listener keeps owning normal navigation.
 */
export function focusFirstCardColdStart(): boolean {
  if (!activeNav) return false;
  const container = activeNav.containerRef.value;
  if (!container) return false;
  const cardSelector = `[${activeNav.cardAttr}]`;
  const active = document.activeElement;
  if (active instanceof HTMLElement && container.contains(active) && findAncestorCard(active, cardSelector)) {
    return false;
  }
  const firstGroup = activeNav.getGroups().find((g) => g.cardIds.length > 0);
  if (!firstGroup) return false;
  const targetEl = container.querySelector<HTMLElement>(
    `[${activeNav.cardAttr}="${CSS.escape(firstGroup.cardIds[0])}"]`,
  );
  if (!targetEl) return false;
  const focusables = getFocusableWithin(targetEl);
  (focusables[0] ?? targetEl).focus();
  return true;
}

/**
 * Focus the card next to `cardId` in its group, or the previous one when it
 * was last - for a caller whose action just removed the card from the
 * section (cardActionBridge's `v`). No-op without a next candidate (a lone
 * remaining card, or no active card list), so it never throws.
 */
export function focusAdjacentCard(cardId: string): void {
  if (!activeNav) return;
  const container = activeNav.containerRef.value;
  if (!container) return;
  const group = activeNav.getGroups().find((g) => g.cardIds.includes(cardId));
  if (!group) return;
  const idx = group.cardIds.indexOf(cardId);
  const targetId = group.cardIds[idx + 1] ?? group.cardIds[idx - 1];
  if (!targetId) return;
  const targetEl = container.querySelector<HTMLElement>(
    `[${activeNav.cardAttr}="${CSS.escape(targetId)}"]`,
  );
  if (!targetEl) return;
  const focusables = getFocusableWithin(targetEl);
  (focusables[0] ?? targetEl).focus();
}

/**
 * Id of the card next to `cardId` within its own group, or null at the
 * group's edge (no wrap) or without an active card list. Read-only - unlike
 * focusAdjacentCard it never touches DOM focus, for callers like the card
 * modal that only need the id to ask the route for a different card.
 */
export function getAdjacentCardInGroup(cardId: string, delta: 1 | -1): string | null {
  if (!activeNav) return null;
  const group = activeNav.getGroups().find((g) => g.cardIds.includes(cardId));
  if (!group) return null;
  return group.cardIds[group.cardIds.indexOf(cardId) + delta] ?? null;
}

/** Exported so SortableSection can find the same focus target after an Alt+move. */
export function getFocusableWithin(card: HTMLElement): HTMLElement[] {
  // The card itself is tabbable (tabIndex=0), put it first.
  const self = card.matches(FOCUSABLE_SELECTOR) ? [card] : [];
  const inner = Array.from(card.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
  // Filter hidden (display:none or aria-hidden=true via offsetParent).
  const visible = inner.filter((el) => el.offsetParent !== null || el === document.activeElement);
  return [...self, ...visible];
}

export interface CardNavGroup {
  // Ordered list of card IDs in visual/logical order.
  cardIds: string[];
}

export interface UseCardKeyboardNavOptions {
  containerRef: Ref<HTMLElement | null>;
  /** Data attribute used to find cards, e.g. "data-card-id". */
  cardAttr?: string;
  /**
   * Where focus lands on a unit the arrows moved to. The default takes the
   * first focusable inside it, which is what a card wants. A unit that is
   * itself the target - the Postvak's messages, which carry `tabindex="-1"`
   * so they stay out of the Tab order - returns itself here.
   */
  focusTarget?: (unit: HTMLElement) => HTMLElement;
  /**
   * Current structure of groups. Each group = one section, such as a
   * block of rows in the Postvak. Order determines Tab-jump between groups.
   * Cards within a group determine arrow-nav order.
   */
  getGroups: () => CardNavGroup[];
}

/**
 * Keyboard navigation between cards:
 * - ArrowUp/ArrowDown (and j/k): previous/next card, flowing into the
 *   adjacent open section at a group's edge. No-op at the absolute edge.
 * - Home/End: first/last card within the SAME group. No-op at the edge.
 * - Tab: after the last focusable inside a card -> first focusable of the next
 *   card (across group boundaries). Shift+Tab the other direction.
 *
 * Implemented via a capture-phase listener on the container, which runs
 * before the section's own bubble-phase move handler (SortableSection.vue).
 * `Alt`+arrow is that handler's move gesture, so this listener leaves it
 * alone (see the altKey check below) rather than moving focus. `Shift`+arrow
 * is reserved for the future "extend selection" gesture (#175): it stays a
 * no-op here too, rather than falling back to a plain-arrow move.
 */
export function useCardKeyboardNav({
  containerRef,
  cardAttr = 'data-card-id',
  getGroups,
  focusTarget = (unit) => getFocusableWithin(unit)[0] ?? unit,
}: UseCardKeyboardNavOptions) {
  // Use a closure ref pattern: keep a stable reference to the latest getGroups
  // so we don't re-add the listener on every groups change.
  let getGroupsLatest = getGroups;

  const cardSelector = `[${cardAttr}]`;

  function findCardElement(container: HTMLElement, id: string): HTMLElement | null {
    return container.querySelector<HTMLElement>(
      `[${cardAttr}="${CSS.escape(id)}"]`,
    );
  }

  function onKeyDown(e: KeyboardEvent) {
    const container = containerRef.value;
    if (!container) return;

    // The shortcut dispatcher runs first and consumed this key: the k of "g k".
    if (e.defaultPrevented) return;

    // Skip when the user is typing in a real editable field within a card
    // (e.g. bubble-menu date-picker). Let the browser handle it.
    if (isEditableTarget(e) && e.key !== 'Escape') {
      // Including arrows - a date-picker wants those itself, so we stay out of the way.
      return;
    }

    const card = findAncestorCard(e.target, cardSelector);
    if (!card) return;
    const currentId = card.getAttribute(cardAttr);
    if (!currentId) return;

    // Build flat list of (groupIdx, cardIdx, id) for Tab navigation.
    const groups = getGroupsLatest();
    let groupIdx = -1;
    let cardIdx = -1;
    for (let gi = 0; gi < groups.length; gi++) {
      const ci = groups[gi].cardIds.indexOf(currentId);
      if (ci >= 0) {
        groupIdx = gi;
        cardIdx = ci;
        break;
      }
    }
    if (groupIdx < 0) return;

    // --- Arrow nav (with j/k aliases) ---
    // j/k are character keys, so they respect the shortcuts_enabled setting
    // and never fire with a modifier held; the arrows are exempt (WCAG 2.1.4)
    // except for Alt (SortableSection's move gesture) and Shift (reserved for
    // the future "extend selection" gesture), neither of which is ours.
    const letterOk =
      shortcutsEnabled.value && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey;
    const isNext = (e.key === 'ArrowDown' && !e.altKey && !e.shiftKey) || (e.key === 'j' && letterOk);
    const isPrev = (e.key === 'ArrowUp' && !e.altKey && !e.shiftKey) || (e.key === 'k' && letterOk);
    if (isNext || isPrev) {
      const delta = isNext ? 1 : -1;
      const group = groups[groupIdx];
      const targetIdx = cardIdx + delta;
      // Group edge: flow into the adjacent open section - down lands on its
      // first card, up on its last. At the absolute edge: leave to browser.
      const targetId =
        targetIdx >= 0 && targetIdx < group.cardIds.length
          ? group.cardIds[targetIdx]
          : getAdjacentGroupCard(groups, groupIdx, delta, isNext ? 'first' : 'last');
      if (!targetId) return;
      const targetEl = findCardElement(container, targetId);
      if (!targetEl) return;
      e.preventDefault();
      e.stopPropagation();
      focusTarget(targetEl).focus();
      return;
    }

    // --- Home/End: first/last card within the group ---
    // Same scope as the arrows: stays inside the current group, never crosses
    // to another section. A no-op (left to the browser) when already at the edge.
    if (e.key === 'Home' || e.key === 'End') {
      const group = groups[groupIdx];
      const targetIdx = e.key === 'Home' ? 0 : group.cardIds.length - 1;
      if (targetIdx === cardIdx) return;
      const targetEl = findCardElement(container, group.cardIds[targetIdx]);
      if (!targetEl) return;
      e.preventDefault();
      e.stopPropagation();
      focusTarget(targetEl).focus();
      return;
    }

    // --- Tab nav: cross-group jump ---
    // Within-card Tab normally cycles through child links/buttons.
    // At the end of that cycle: Tab jumps to the first card of the NEXT
    // group (the next section), NOT the next card in the same group -
    // for that you use the arrows.
    if (e.key === 'Tab') {
      const focusables = getFocusableWithin(card);
      if (focusables.length === 0) return;
      const active = document.activeElement as HTMLElement | null;
      if (!active) return;
      const activeIdx = focusables.indexOf(active);
      if (activeIdx < 0) return;

      if (!e.shiftKey && activeIdx === focusables.length - 1) {
        // Last focusable in card -> first card of the NEXT group.
        const next = getAdjacentGroupCard(groups, groupIdx, +1, 'first');
        if (!next) return; // let Tab continue naturally (to header outside board).
        const nextEl = findCardElement(container, next);
        if (!nextEl) return;
        const nextFocusables = getFocusableWithin(nextEl);
        const firstNext = nextFocusables[0] ?? nextEl;
        e.preventDefault();
        firstNext.focus();
        return;
      }
      if (e.shiftKey && activeIdx === 0) {
        // First focusable -> first card of the previous group. Within the
        // same section you go back via arrows.
        const prev = getAdjacentGroupCard(groups, groupIdx, -1, 'first');
        if (!prev) return;
        const prevEl = findCardElement(container, prev);
        if (!prevEl) return;
        const prevFocusables = getFocusableWithin(prevEl);
        const lastPrev = prevFocusables[prevFocusables.length - 1] ?? prevEl;
        e.preventDefault();
        lastPrev.focus();
        return;
      }
      // Within-card Tab is left to the browser.
    }

    // --- Enter on the card element itself -> open-modal ---
    // Required because SortableSection's own keydown handling listens on the
    // same tree; we intercept Enter in capture phase.
    if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const active = document.activeElement;
      if (!(active instanceof HTMLElement)) return;
      // Only when focus is on the card-tab-target itself - not on an
      // inner button/link (those keep their own Enter behavior).
      const tag = active.tagName;
      if (tag === 'BUTTON' || tag === 'A' || tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      // Must be a focusable-target-within-card (tabindex=0).
      if (active.getAttribute('tabindex') !== '0') return;
      // Must be inside the current card.
      if (!card.contains(active)) return;
      e.preventDefault();
      e.stopPropagation();
      active.click();
    }
  }

  // We need to update getGroupsLatest when getGroups changes (called from composable setup).
  // But since this composable is set up once, we expose an update function.
  function updateGetGroups(fn: () => CardNavGroup[]) {
    getGroupsLatest = fn;
  }

  // Capture the container in a closure so onUnmounted can remove the listener
  // even if Vue has already nulled containerRef.value by then.
  let attachedContainer: HTMLElement | null = null;

  const nav = { containerRef, getGroups: () => getGroupsLatest(), cardAttr };

  onMounted(() => {
    attachedContainer = containerRef.value;
    // Capture phase so we run before the bubble-phase move handler on the
    // section list (SortableSection.vue owns Alt+arrow).
    attachedContainer?.addEventListener('keydown', onKeyDown, true);
    activeNav = nav;
  });

  onUnmounted(() => {
    attachedContainer?.removeEventListener('keydown', onKeyDown, true);
    attachedContainer = null;
    if (activeNav === nav) activeNav = null;
  });

  return { updateGetGroups };
}

/**
 * Find a card in the nearest non-empty group in the given direction.
 * `position` picks which end: Tab always lands on 'first'; arrow-up flow
 * wants 'last' so k/ArrowUp walk the previous section bottom-up.
 */
function getAdjacentGroupCard(
  groups: CardNavGroup[],
  groupIdx: number,
  delta: 1 | -1,
  position: 'first' | 'last',
): string | null {
  let gi = groupIdx + delta;
  while (gi >= 0 && gi < groups.length) {
    const g = groups[gi];
    if (g.cardIds.length > 0) {
      return position === 'first' ? g.cardIds[0] : g.cardIds[g.cardIds.length - 1];
    }
    gi += delta;
  }
  return null;
}
