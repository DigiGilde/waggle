import type { Card } from '../types/api';

/** Section-keys for the Inbox-route, used as collapse-state map keys. */
export type InboxSectionKey =
  | 'doe-nu'
  | 'wacht-op-verzending'
  | 'nieuw'
  | 'backlog'
  | 'bubble-up'
  | 'voltooid';

/** Default open/closed state for Inbox-sections on first load. */
export const INBOX_SECTION_DEFAULTS: Record<InboxSectionKey, boolean> = {
  'doe-nu': true,
  'wacht-op-verzending': false,
  nieuw: true,
  backlog: false,
  'bubble-up': false,
  voltooid: false,
};

export interface FocusSections {
  doeNu: Card[];
  nieuw: Card[];
  backlog: Card[];
  bubbleUp: Card[];
  voltooid: Card[];
}

/**
 * Partition inbox cards into the five Focus-view sections.
 *
 * Precedence rules (first match wins):
 * 1. completed_at != null -> voltooid
 * 2. bubble_up_at in the future -> bubbleUp
 * 3. bubble_up_at in the past (due) -> doeNu
 * 4. started_at != null -> doeNu
 * 5. viewed_at == null -> nieuw
 * 6. fallback -> backlog
 *
 * Sort order per section:
 * - doeNu, backlog: position desc (matches kanban ordering)
 * - bubbleUp: bubble_up_at asc (soonest first)
 * - voltooid: updated_at desc (most-recent first)
 * - nieuw: input order
 *
 * @param cards Input list (typically result of useCards()). Reading-list
 *              cards are not expected here; the API filters by track=inbox.
 * @param nowMs Current timestamp in ms (Date.now() at call site). Pass as
 *              parameter so tests can pin time without mocking globals.
 */
export function partitionInboxSections(cards: Card[], nowMs: number): FocusSections {
  const out: FocusSections = {
    doeNu: [],
    nieuw: [],
    backlog: [],
    bubbleUp: [],
    voltooid: [],
  };

  for (const card of cards) {
    const bubbleAt = card.bubble_up_at ? Date.parse(card.bubble_up_at) : null;
    const bubbleFuture = bubbleAt !== null && bubbleAt > nowMs;
    const bubbleDue = bubbleAt !== null && bubbleAt <= nowMs;

    if (card.completed_at !== null) {
      out.voltooid.push(card);
    } else if (bubbleFuture) {
      out.bubbleUp.push(card);
    } else if (bubbleDue) {
      out.doeNu.push(card);
    } else if (card.started_at !== null) {
      out.doeNu.push(card);
    } else if (card.viewed_at === null) {
      out.nieuw.push(card);
    } else {
      out.backlog.push(card);
    }
    // reading_list track is filtered server-side; ignore if it leaks through.
  }

  out.doeNu.sort((a, b) => b.position - a.position);
  out.backlog.sort((a, b) => b.position - a.position);
  out.bubbleUp.sort((a, b) => {
    const at = a.bubble_up_at ? Date.parse(a.bubble_up_at) : 0;
    const bt = b.bubble_up_at ? Date.parse(b.bubble_up_at) : 0;
    return at - bt;
  });
  out.voltooid.sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at));

  return out;
}
