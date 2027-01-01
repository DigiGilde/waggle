import type { Card } from '../types/api';

/** Section-keys for the Nog te doen route, used as collapse-state map keys. */
export type TodoSectionKey =
  | 'doe-nu'
  | 'nieuw'
  | 'backlog'
  | 'bubble-up'
  | 'voltooid';

/** Default open/closed state for Nog te doen sections on first load. */
export const TODO_SECTION_DEFAULTS: Record<TodoSectionKey, boolean> = {
  'doe-nu': true,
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
 * Patch fields that take a card out of Nieuw. A move that leaves started_at empty
 * needs them, or a card that never left Nieuw falls back into it.
 */
export function leaveNieuwFields(card: Card): { viewed_at?: string } {
  if (card.track !== 'todo' || card.viewed_at !== null) return {};
  return { viewed_at: new Date().toISOString() };
}

/**
 * Partition todo cards into the five Focus-view sections.
 *
 * Precedence rules (first match wins):
 * 1. completed_at != null -> voltooid
 * 2. bubble_up_at in the future -> bubbleUp
 * 3. bubble_up_at in the past (due) -> doeNu
 * 4. started_at != null -> doeNu
 * 5. viewed_at == null -> nieuw (no choice made yet, opening it changes nothing)
 * 6. fallback -> backlog
 *
 * Sort order per section:
 * - doeNu, backlog: position desc (manual drag order)
 * - bubbleUp: bubble_up_at asc (soonest first)
 * - voltooid: updated_at desc (most-recent first)
 * - nieuw: input order
 *
 * @param cards Input list (typically result of useCards()). Reading-list
 *              cards are not expected here; the API filters by track=todo.
 * @param nowMs Current timestamp in ms (Date.now() at call site). Pass as
 *              parameter so tests can pin time without mocking globals.
 */
export function partitionTodoSections(cards: Card[], nowMs: number): FocusSections {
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
