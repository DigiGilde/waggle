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
  backlog: 'inbox',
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

export type Stage = keyof typeof STAGE_ICON;
