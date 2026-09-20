/**
 * What a Postvak row shows in its reserved icon slot, in one place.
 *
 * The row renders it and the list reserves width for it, so the two have to
 * agree: a list that reserves nothing while a row still draws a face would
 * push that row's name out of line with the rest.
 *
 * Only identity goes here - who a conversation is with, or which team a
 * channel belongs to. State (a private
 * channel's padlock, a muted channel's speaker) was noise in front of every
 * name, and the row's aria-label already says "gedempt" out loud.
 *
 * Do not annotate the return of `rowSlotIcon` as `string` - the inferred
 * literal union is what type-checks the name against `nldd-icon`.
 */
import type { PostvakRowData } from '../api/unread';

/** The one face a DM row shows: the other person. A group shows an icon
 *  instead, so it needs none. */
export function rowAvatarIds(row: PostvakRowData): string[] {
  return row.channel_type === 'D' ? row.participant_ids.slice(0, 1) : [];
}

/** The icon for a row with no face of its own: a group says it is a group, a
 *  DM without a usable avatar falls back to a person. A channel shows
 *  nothing. */
export function rowSlotIcon(row: PostvakRowData) {
  if (rowAvatarIds(row).length) return null;
  if (row.channel_type === 'G') return 'person-2';
  if (row.channel_type === 'D') return 'person';
  return null;
}

/** The team a channel row belongs to, or "" when there is none: a DM and a
 *  group carry no team and show their own face or icon instead. */
export function rowTeamId(row: PostvakRowData): string {
  if (row.channel_type === 'D' || row.channel_type === 'G') return '';
  return row.team_id ?? '';
}

/** The team whose logo anchors a channel row, or "" when it shows none. Every
 *  team has a Town Square, so the channel name alone identifies nothing -
 *  unless a heading above the row already names the team. */
export function rowTeamLogoId(row: PostvakRowData, teamInHeading = false): string {
  return teamInHeading ? '' : rowTeamId(row);
}

function rowNeedsIconSlot(row: PostvakRowData, teamInHeading = false): boolean {
  return (
    rowAvatarIds(row).length > 0 ||
    rowSlotIcon(row) !== null ||
    rowTeamLogoId(row, teamInHeading) !== ''
  );
}

/** Whether one rendered list reserves the slot: only when a row in THAT list
 *  draws in it. Reserving it anyway put 44px of dead space between the chevron
 *  and every name. */
export function listNeedsIconSlot(rows: PostvakRowData[], teamInHeading = false): boolean {
  return rows.some((row) => rowNeedsIconSlot(row, teamInHeading));
}
