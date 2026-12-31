import type { AccountTarget, AllTargetsState } from '../api/mmCompose';

export interface ChannelGroup {
  /** `<accountId>:<team>` */
  key: string;
  /** In the address of its list: the id of a team, 'none' or 'dm'. */
  team: string;
  kind: 'team' | 'other' | 'direct';
  label: string;
  accountId: string;
  accountLabel: string;
  teamId: string | null;
  items: AccountTarget[];
}

// Same options as Mattermost's own team and channel sorting.
const collator = new Intl.Collator(undefined, { numeric: true });

function byName(a: AccountTarget, b: AccountTarget): number {
  return collator.compare(a.display_name, b.display_name);
}

function byRecency(a: AccountTarget, b: AccountTarget): number {
  return b.last_post_at - a.last_post_at || byName(a, b);
}

function isConversation(t: AccountTarget): boolean {
  return t.channel_type === 'D' || t.channel_type === 'G';
}

/**
 * One group per team and one for the direct messages of each server, in
 * Mattermost's default sidebar order: teams and channels by name, direct
 * messages by recency.
 */
export function groupChannels(
  items: AccountTarget[],
  accounts: AllTargetsState['accounts'],
): ChannelGroup[] {
  return accounts.flatMap(({ id, label: accountLabel }) => {
    const account = { accountId: id, accountLabel };
    const teams = new Map<string, ChannelGroup>();
    const other: AccountTarget[] = [];
    const direct: AccountTarget[] = [];

    for (const t of items) {
      if (t.accountId !== id) continue;
      if (isConversation(t)) {
        direct.push(t);
      } else if (!t.team_id || !t.team_display_name) {
        // The server sends an id without a name for a team it cannot look up.
        other.push(t);
      } else {
        const team = teams.get(t.team_id);
        if (team) team.items.push(t);
        else {
          teams.set(t.team_id, {
            ...account,
            key: `${id}:${t.team_id}`,
            team: t.team_id,
            kind: 'team',
            label: t.team_display_name,
            teamId: t.team_id,
            items: [t],
          });
        }
      }
    }

    const groups = [...teams.values()].sort((a, b) => collator.compare(a.label, b.label));
    groups.push({
      ...account, key: `${id}:none`, team: 'none', kind: 'other', label: 'Overige kanalen', teamId: null, items: other,
    });
    for (const g of groups) g.items.sort(byName);
    groups.push({
      ...account,
      key: `${id}:dm`,
      team: 'dm',
      kind: 'direct',
      label: 'Directe berichten',
      teamId: null,
      items: direct.sort(byRecency),
    });
    return groups.filter((g) => g.items.length > 0);
  });
}
