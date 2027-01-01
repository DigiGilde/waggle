import type { CardContent, ChannelType } from '../types/api';

export type ChannelTargetKind = 'channel' | 'dm' | 'group';

export interface ChannelTarget {
  kind: ChannelTargetKind;
  /** Display name. Empty when the source has the kind but not the name -
   *  callers/parts functions fall back to generic wording. A DM keeps its
   *  '@' (a username sigil, not a channel one). */
  name: string;
}

/** From a card's live content, with the card's own channel slug as fallback.
 *  The kind and the display name only exist on the content, so a card whose
 *  content is still loading (or whose post is gone) degrades to the slug and
 *  is named as a plain channel. */
export function channelTargetFromContent(
  content: CardContent | null | undefined,
  channelName: string | null | undefined,
): ChannelTarget | null {
  const slug = channelName?.trim() || '';
  const display = content?.channel_display_name?.trim() || '';
  if (content?.channel_type === 'D') {
    const username = content.author_username?.trim();
    return { kind: 'dm', name: username ? `@${username}` : '' };
  }
  if (content?.channel_type === 'G') {
    return { kind: 'group', name: display };
  }
  const text = display || slug;
  return text ? { kind: 'channel', name: text } : null;
}

/** From an outgoing post's own denormalised columns (no card involved). A
 *  post always has a destination, so - unlike channelTargetFromContent - this
 *  never returns null. */
export function channelTargetFromPost(post: {
  channel_type?: ChannelType | null;
  channel_display_name?: string | null;
  team_display_name?: string | null;
}): ChannelTarget {
  const type = post.channel_type;
  const name = post.channel_display_name?.trim() || '';
  if (type === 'D') return { kind: 'dm', name };
  if (type === 'G') return { kind: 'group', name };
  const team = post.team_display_name?.trim();
  return { kind: 'channel', name: team && name ? `${name} · ${team}` : name };
}

/** Mid-sentence lead word plus the name, for callers that compose their own
 *  sentence ("Nieuw bericht " + lead + " " + name). Lead is lower-case;
 *  sentence-initial callers capitalise it themselves. */
export function channelTargetParts(t: ChannelTarget | null): { lead: string; name: string } | null {
  if (!t) return null;
  // "aan" is a bare preposition - unlike the other two leads it does not
  // carry the kind noun, so an unnamed DM still needs a filler word.
  if (t.kind === 'dm') return { lead: 'aan', name: t.name || 'iemand' };
  if (t.kind === 'group') return { lead: 'in groepsgesprek', name: t.name };
  return { lead: 'in kanaal', name: t.name };
}

/** Compact label for chips and aria-labels: no preposition. */
export function channelTargetLabel(t: ChannelTarget | null): string | null {
  if (!t) return null;
  if (t.kind === 'dm') return t.name || 'Direct bericht';
  if (t.kind === 'group') return t.name ? `groepsgesprek ${t.name}` : 'groepsgesprek';
  return t.name ? `kanaal ${t.name}` : 'kanaal';
}

/** The line under a channel's name: its team or what kind of conversation it
 *  is, and its server on a page that names those. */
export function channelMeta(
  channel: {
    channel_type?: ChannelType | null;
    team_display_name?: string | null;
    username?: string | null;
  },
  server?: string | null,
): string | undefined {
  let kind = channel.team_display_name;
  if (channel.channel_type === 'G') kind = 'Groepsgesprek';
  if (channel.channel_type === 'D') {
    kind = channel.username ? `@${channel.username}` : 'Direct bericht';
  }
  return [kind, server].filter(Boolean).join(', ') || undefined;
}
