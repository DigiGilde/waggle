/**
 * One icon per concept, so a section header and the button that sends a card
 * there can never drift apart.
 *
 * Names come from the NLDD icon set. `<nldd-icon>` fails silently on an unknown
 * name (empty box, no warning), so verify additions against the icon registry in
 * `@nldd/design-system/dist/components/content/icon/icon-registry.js`.
 */

/** Where a card sits: the sections, and the status buttons that move it there. */
export const STAGE_ICON = {
  'doe-nu': 'flag',
  nieuw: 'sparkles',
  // Not 'inbox' (TRACK_ICON.inbox owns it, and both sit in one card menu) and
  // not 'rectangle-stack', which at 16px is the same lidded box as file-box two
  // rows below. The composer's task-list button shares this glyph, but the two
  // never appear together.
  backlog: 'check-list',
  'bubble-up': 'timer',
  voltooid: 'file-box',
  ongelezen: 'book',
  gelezen: 'file-box',
} as const;

/** Which list a card lives in: nav items and the track-switch buttons. */
export const TRACK_ICON = {
  inbox: 'inbox',
  reading_list: 'book',
} as const;

/**
 * Verbs, not states. "Voltooi" and "Markeer als gelezen" are things you do, so
 * they get a check-mark - the archive box of STAGE_ICON.voltooid would promise
 * "archive this" instead.
 */
export const ACTION_ICON = {
  complete: 'check-mark',
} as const;

/** The overview pages (menu items and their routes), plus the per-card
 *  actions that lead there ("Notitie" on a card = the Notities page). */
export const OVERVIEW_ICON = {
  drafts: 'file-text',
  outbox: 'paper-plane',
  notes: 'file-text-pencil',
  terms: 'file-text-badge-check-mark',
} as const;

/** Sections on the Uitgaande-post overview. 'wacht' matches QueuedSection's
 *  clock so the same concept looks the same on every page; 'verzonden' is
 *  history and gets the archive box, like voltooid/gelezen. */
export const OUTBOX_SECTION_ICON = {
  mislukt: 'exclamation-triangle',
  wacht: 'clock-arrow-clockwise',
  verzonden: 'file-box',
} as const;

export type Stage = keyof typeof STAGE_ICON;
