import type { AccountTarget, AllTargetsState, SidebarState } from '../api/mmCompose';
import type { SidebarCategory } from '../types/api';

export interface ChannelSection {
  /**
   * `<group key>:<name>`. The name is the id of a category the reader made and
   * a fixed word otherwise: the id of a built-in one holds the Mattermost user id.
   */
  key: string;
  label: string;
  /** Folded in Mattermost. */
  collapsed: boolean;
  items: AccountTarget[];
}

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
  /** With sections: theirs, one after the other. */
  items: AccountTarget[];
  /** Two or more, or none at all. */
  sections?: ChannelSection[];
}

// Same options as Mattermost's own team and channel sorting.
const collator = new Intl.Collator(undefined, { numeric: true });

function byName(a: AccountTarget, b: AccountTarget): number {
  return collator.compare(a.display_name, b.display_name);
}

function byRecency(a: AccountTarget, b: AccountTarget): number {
  return b.last_post_at - a.last_post_at || byName(a, b);
}

function mutedLast(a: AccountTarget, b: AccountTarget): number {
  return Number(a.muted) - Number(b.muted) || byName(a, b);
}

function isConversation(t: AccountTarget): boolean {
  return t.channel_type === 'D' || t.channel_type === 'G';
}

/** Where an id stands in a stored order. One it does not name comes last. */
function placeIn(order: string[]): (id: string) => number {
  const place = new Map<string, number>();
  for (const id of order) if (!place.has(id)) place.set(id, place.size);
  return (id) => place.get(id) ?? place.size;
}

function sortCategory(items: AccountTarget[], category: SidebarCategory): AccountTarget[] {
  if (category.sorting === 'recent') return items.sort(byRecency);
  if (category.sorting === 'alpha') return items.sort(mutedLast);
  const place = placeIn(category.channel_ids);
  return items.sort((a, b) => place(a.channel_id) - place(b.channel_id) || byName(a, b));
}

function categoryLabel(category: SidebarCategory): string {
  if (category.kind === 'favorites') return 'Favorieten';
  if (category.kind === 'channels') return 'Kanalen';
  return category.display_name.trim() || 'Naamloze categorie';
}

function withSections(group: ChannelGroup, sections: ChannelSection[]): ChannelGroup {
  const filled = sections.filter((s) => s.items.length > 0);
  const items = filled.flatMap((s) => s.items);
  return filled.length > 1 ? { ...group, items, sections: filled } : { ...group, items };
}

function arrangeTeam(group: ChannelGroup, stored: SidebarCategory[]): ChannelGroup {
  const categories = stored.some((c) => c.kind === 'channels')
    ? stored
    : [...stored, {
        id: 'channels', kind: 'channels', display_name: '', sorting: 'alpha', collapsed: false, channel_ids: [],
      } satisfies SidebarCategory];

  const categoryOf = new Map<string, SidebarCategory>();
  for (const category of categories) {
    for (const id of category.channel_ids) {
      if (!categoryOf.has(id)) categoryOf.set(id, category);
    }
  }
  const fallback = categories.find((c) => c.kind === 'channels')!;
  const contents = new Map<SidebarCategory, AccountTarget[]>(categories.map((c) => [c, []]));
  for (const t of group.items) contents.get(categoryOf.get(t.channel_id) ?? fallback)!.push(t);

  const taken = new Map<string, number>();
  const sectionKey = (c: SidebarCategory) => {
    const name = c.kind === 'custom' ? c.id : c.kind;
    const count = (taken.get(name) ?? 0) + 1;
    taken.set(name, count);
    return count === 1 ? `${group.key}:${name}` : `${group.key}:${name}:${count}`;
  };

  return withSections(group, categories.map((c) => ({
    key: sectionKey(c),
    label: categoryLabel(c),
    collapsed: c.collapsed,
    items: sortCategory(contents.get(c)!, c),
  })));
}

/**
 * One group per team and one for the direct messages of each server. Teams and
 * channels follow the reader's own Mattermost sidebar where `arrangements` has
 * it, and Mattermost's default order otherwise: by name, and direct messages
 * by recency.
 */
export function groupChannels(
  items: AccountTarget[],
  accounts: AllTargetsState['accounts'],
  arrangements: Record<string, SidebarState> = {},
): ChannelGroup[] {
  return accounts.flatMap(({ id, label: accountLabel }) => {
    const account = { accountId: id, accountLabel };
    const state = arrangements[id];
    const sidebar = typeof state === 'object' ? state : undefined;
    const teams = new Map<string, ChannelGroup & { teamId: string }>();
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

    const place = placeIn(sidebar?.team_order ?? []);
    const groups: ChannelGroup[] = [...teams.values()]
      .sort((a, b) => place(a.teamId) - place(b.teamId) || collator.compare(a.label, b.label))
      .map((g) => {
        const stored = sidebar?.teams.find((t) => t.team_id === g.teamId);
        return stored ? arrangeTeam(g, stored.categories) : { ...g, items: g.items.sort(byName) };
      });
    groups.push({
      ...account,
      key: `${id}:none`,
      team: 'none',
      kind: 'other',
      label: 'Overige kanalen',
      teamId: null,
      items: other.sort(byName),
    });

    direct.sort(byRecency);
    const favorites = new Set(
      sidebar?.teams.flatMap((t) => t.categories)
        .filter((c) => c.kind === 'favorites')
        .flatMap((c) => c.channel_ids),
    );
    const dm: ChannelGroup = {
      ...account,
      key: `${id}:dm`,
      team: 'dm',
      kind: 'direct',
      label: 'Directe berichten',
      teamId: null,
      items: direct,
    };
    groups.push(withSections(dm, [
      {
        key: `${dm.key}:favorites`,
        label: 'Favorieten',
        collapsed: false,
        items: direct.filter((t) => favorites.has(t.channel_id)),
      },
      {
        key: `${dm.key}:others`,
        label: 'Overige gesprekken',
        collapsed: false,
        items: direct.filter((t) => !favorites.has(t.channel_id)),
      },
    ]));
    return groups.filter((g) => g.items.length > 0);
  });
}
