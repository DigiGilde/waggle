/** Where a channel, a conversation or a team in a list leads, and what tells it apart. */
import type { RouteLocationRaw } from 'vue-router';

import type { AccountTarget } from '../api/mmCompose';
import type { ChannelGroup } from './channelGroups';

export function channelRoute(t: AccountTarget): RouteLocationRaw {
  return { name: 'channel', params: { accountId: t.accountId, channelId: t.channel_id } };
}

export function teamRoute(g: ChannelGroup): RouteLocationRaw {
  return { name: 'channel-team', params: { accountId: g.accountId, team: g.team } };
}

/** What tells conversations with the same name apart. A channel has its team for that. */
export function conversationText(t: AccountTarget): string | undefined {
  if (t.channel_type === 'G') return 'Groepsgesprek';
  return t.channel_type === 'D' && t.username ? `@${t.username}` : undefined;
}
