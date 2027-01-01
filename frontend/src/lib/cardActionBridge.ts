// Registration seam so a keyboard shortcut can run the focused card's own
// quick action, without recomputing the buckets or the per-list quickActions
// that decide whether that action's button is even shown - CardRow is the
// only place that already has both. On the page of a message CardDetails takes
// the seam, for as long as that page is there. Same identity-guarded singleton
// pattern as `activeNav` in useCardKeyboardNav.ts: a stale unregister (e.g.
// from an unmount race) must never clear a newer registration.

import type { ShortcutId } from './shortcuts';

export interface CardActionKeySpec {
  key: string;
  /**
   * Restricts a two-way quick action (e.g. 'toggle-read') to one direction.
   * Some keys name a destination rather than a switch - 'v' means "afgehandeld",
   * not "toggle" - even though the button behind it is a toggle.
   */
  guard?: (buckets: { isRead: boolean }) => boolean;
}

export interface CardActionRunner {
  /** Runs the first shown, enabled quick action matching one of `actionKeys`
   * (key present, `show()` true, and `guard` - if any - true). Returns false
   * when none matches - the governing rule is that a key does exactly what
   * the card's own button does, and nothing when that button isn't there.
   * CardDetails has no quick actions and goes by `name`. */
  run: (actionKeys: readonly CardActionKeySpec[], name: CardActionName) => boolean;
  /** 'b': opens the card's own bubble-up popover and moves focus into it.
   * Unlike `run`, this never mutates and never advances focus - the popover
   * owns the interaction from here. */
  openBubblePopover: () => boolean;
  /** 'w': moves the card to the other track (todo <-> reading list), the
   * one shortcut that follows the page of the message rather than a row
   * button. */
  switchTrack: () => boolean;
  /** 'r': puts the cursor in the reply field, on the page of the message.
   * Never mutates and never shows a notification - nothing has changed yet,
   * only where the cursor is. */
  openForReply: () => boolean;
  /** 'j'/'k' on the page of a message: goes to the one after or before it. In
   * a list those keys move focus instead (useCardKeyboardNav). */
  step?: (delta: 1 | -1) => boolean;
}

let active: CardActionRunner | null = null;

export function registerCardActionRunner(runner: CardActionRunner): void {
  active = runner;
}

export function unregisterCardActionRunner(runner: CardActionRunner): void {
  if (active === runner) active = null;
}

// Each shortcut name maps to the CardRowQuickAction key(s) it can trigger -
// one per list config, since todo and reading-list name the same gesture
// differently ('complete' vs 'toggle-read'). Extend this map (and
// CardActionName) when a new letter needs a card action; the dispatcher
// itself never needs to know the underlying key.
const ACTION_KEYS = {
  v: [
    { key: 'complete' },
    // 'toggle-read' is the reading-list button's own two-way toggle; 'v' is
    // one-way (unread -> read only). The way back is 'd', not 'v' again.
    { key: 'toggle-read', guard: (b: { isRead: boolean }) => !b.isRead },
  ],
  d: [
    { key: 'to-doe-nu' },
    { key: 'pop-bubble' },
    { key: 'toggle-read', guard: (b: { isRead: boolean }) => b.isRead },
  ],
  l: [
    { key: 'to-backlog-new' },
    { key: 'to-backlog-other' },
  ],
} as const;

export type CardActionName = keyof typeof ACTION_KEYS;

export function matchQuickAction<A extends { key: string }>(
  actions: readonly A[],
  specs: readonly CardActionKeySpec[],
  isShown: (action: A) => boolean,
  buckets: { isRead: boolean },
): A | undefined {
  return actions.find((a) => {
    const spec = specs.find((s) => s.key === a.key);
    return !!spec && isShown(a) && (!spec.guard || spec.guard(buckets));
  });
}

const ACTION_SHORTCUT: Record<CardActionName, ShortcutId> = {
  v: 'item.complete',
  d: 'item.doeNu',
  l: 'item.backlog',
};

const SWITCH_TRACK_ACTIONS = new Set(['to-reading-list']);

export function quickActionShortcut<A extends { key: string }>(
  action: A,
  actions: readonly A[],
  isShown: (action: A) => boolean,
  buckets: { isRead: boolean },
): ShortcutId | null {
  if (SWITCH_TRACK_ACTIONS.has(action.key)) return 'item.switchTrack';
  for (const name of Object.keys(ACTION_KEYS) as CardActionName[]) {
    if (matchQuickAction(actions, ACTION_KEYS[name], isShown, buckets) === action) return ACTION_SHORTCUT[name];
  }
  return null;
}

/** Runs the focused card's quick action for `name`. False - and the key is
 * not consumed - when no card is focused, or its config has no matching
 * action shown right now. */
export function runAction(name: CardActionName): boolean {
  if (!active) return false;
  return active.run(ACTION_KEYS[name], name);
}

/** 'b': see CardActionRunner.openBubblePopover. */
export function runOpenBubblePopover(): boolean {
  if (!active) return false;
  return active.openBubblePopover();
}

/** 'w': see CardActionRunner.switchTrack. */
export function runSwitchTrack(): boolean {
  if (!active) return false;
  return active.switchTrack();
}

/** 'r': see CardActionRunner.openForReply. */
export function runOpenForReply(): boolean {
  if (!active) return false;
  return active.openForReply();
}

/** 'j'/'k': see CardActionRunner.step. */
export function runStep(delta: 1 | -1): boolean {
  return active?.step?.(delta) ?? false;
}

export function _resetCardActionBridgeForTests(): void {
  active = null;
}
