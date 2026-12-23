/**
 * One icon per concept, so a section header and the button that sends a card
 * there can never drift apart.
 *
 * Names come from the NLDD icon set. `<nldd-icon>` fails silently on an unknown
 * name (empty box, no warning), so verify additions against the icon registry in
 * `@nldd/design-system/dist/components/content/icon/icon-registry.js`.
 */
import type { ChannelType } from '../types/api';

/** Where a card sits: the sections, and the status buttons that move it there. */
export const STAGE_ICON = {
  'doe-nu': 'flag',
  nieuw: 'sparkles',
  // Not 'clipboard' (TRACK_ICON.todo owns it, and both sit in one card menu) and
  // not 'rectangle-stack', which at 16px is the same lidded box as file-box two
  // rows below.
  backlog: 'check-list',
  'bubble-up': 'timer',
  voltooid: 'file-box',
  ongelezen: 'book',
  gelezen: 'file-box',
} as const;

/** Which list a card lives in: nav items and the track-switch buttons. */
export const TRACK_ICON = {
  todo: 'clipboard',
  reading_list: 'book',
} as const;

/**
 * Verbs, not states. "Voltooi" and "Markeer als gelezen" are things you do, so
 * they get a check-mark - the archive box of STAGE_ICON.voltooid would promise
 * "archive this" instead.
 */
export const ACTION_ICON = {
  complete: 'check-mark',
  compose: 'file-text-pencil',
  edit: 'pencil',
  resend: 'arrow-clockwise',
  delete: 'trash',
  copyLink: 'link',
} as const;

/** The overview pages (menu items and their routes), plus the per-card
 *  actions that lead there ("Notitie" on a card = the Notities page). */
export const OVERVIEW_ICON = {
  drafts: 'file-text',
  outbox: 'paper-plane',
  notes: 'file-text-pencil',
  terms: 'file-text-badge-check-mark',
  releases: 'megaphone',
  // Freed by moving the task list to clipboard (see TRACK_ICON.todo above).
  postvak: 'inbox',
  // Binoculars, not bell: you scan Meelezen, you do not read it.
  meelezen: 'binoculars',
  status: 'face-smiling',
  channels: 'message-rectangle-text',
  search: 'magnifier',
} as const;

/** What a Mattermost channel is: a channel, a group or a direct conversation. */
export const CHANNEL_KIND_ICON = {
  channel: 'message-rectangle-text',
  group: 'person-2',
  person: 'person',
} as const;

/** No type is someone without a conversation yet. */
export function channelKindIcon(type: ChannelType | null | undefined) {
  if (type === 'O' || type === 'P') return CHANNEL_KIND_ICON.channel;
  return type === 'G' ? CHANNEL_KIND_ICON.group : CHANNEL_KIND_ICON.person;
}

/** What sets a channel apart in a list of all of them. */
export const CHANNEL_STATE_ICON = {
  muted: 'speaker-slash',
} as const;

/** The two panels a card can expand over its message: the channel around it
 *  (which carries the thread nested in it), and that thread on its own. */
export const PANEL_ICON = {
  context: 'rectangle-stack-text',
  thread: 'message-rectangle-text',
} as const;

/** The buttons that hide and show a panel beside the page. The menu has its
 *  own, so that a bar never has the same one twice. */
export const SIDE_PANEL_ICON = {
  menu: 'menu',
  panel: 'sidebar-left',
  back: 'chevron-left',
} as const;

/** Sections on the Uitgaande-post overview. 'verzonden' is history and gets
 *  the archive box, like voltooid/gelezen. */
export const OUTBOX_SECTION_ICON = {
  mislukt: 'exclamation-triangle',
  wacht: 'clock-arrow-clockwise',
  verzonden: 'file-box',
} as const;

export type Stage = keyof typeof STAGE_ICON;
