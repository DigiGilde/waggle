/** Channels and conversations for the tests of the panels that list them. */
import type { Component } from 'vue';
import { createMemoryHistory, createRouter, type Router } from 'vue-router';

import type { AccountTarget, AllTargetsState } from '../../api/mmCompose';
import { rowKey, type PostvakRowData } from '../../api/unread';
import type { Sidebar, SidebarCategory } from '../../types/api';

export function target(channelId: string, overrides: Partial<AccountTarget> = {}): AccountTarget {
  return {
    kind: 'channel',
    channel_id: channelId,
    channel_type: 'O',
    display_name: channelId,
    team_id: 't1',
    team_display_name: 'Digitale Overheid',
    avatar_version: 0,
    last_post_at: 0,
    last_viewed_at: 0,
    muted: false,
    accountId: 'a1',
    accountLabel: 'Rijksoverheid',
    ...overrides,
  };
}

/** What is unread, as routes/Kanalen.vue hands it to the panels. */
export function unreadIn(...rows: Partial<PostvakRowData>[]): Map<string, PostvakRowData> {
  return new Map(
    rows.map((overrides) => {
      const row: PostvakRowData = {
        channel_id: 'algemeen',
        channel_type: 'O',
        display_name: 'algemeen',
        unread_count: 3,
        mention_count: 0,
        muted: false,
        auto_follow_threads: false,
        participant_ids: [],
        team_id: 't1',
        team_display_name: 'Digitale Overheid',
        team_name: 'digitale-overheid',
        threads: [],
        priority: 'top',
        priority_source: 'default',
        last_activity_at: 1000,
        accountId: 'a1',
        ...overrides,
      };
      return [rowKey(row), row];
    }),
  );
}

const CONVERSATION = { kind: 'conversation', team_id: null, team_display_name: null } as const;

export const NOOR = target('dm-1', {
  ...CONVERSATION, channel_type: 'D', display_name: 'Noor Bakker', username: 'noor',
});
export const GROUP = target('gm-1', { ...CONVERSATION, channel_type: 'G', display_name: 'Noor, Sam' });

export const OPS = { team_id: 't2', team_display_name: 'Beheer en Operatie' };
export const ON_A2 = { accountId: 'a2', accountLabel: 'Gemeente' };

export const ONE_ACCOUNT = [{ id: 'a1', label: 'Rijksoverheid' }];
export const TWO_ACCOUNTS = [...ONE_ACCOUNT, { id: 'a2', label: 'Gemeente' }];

export function targetsState(state: Partial<AllTargetsState> = {}): AllTargetsState {
  return {
    items: [],
    accounts: ONE_ACCOUNT,
    hasNoAccount: false,
    isLoading: false,
    isPartial: false,
    pendingAccountIds: [],
    isAllFailed: false,
    accountErrors: [],
    refetch: () => {},
    ...state,
  };
}

/** A category of the reader's own sidebar in Mattermost. */
export function category(
  kind: SidebarCategory['kind'], channelIds: string[], overrides: Partial<SidebarCategory> = {},
): SidebarCategory {
  return {
    id: `cat-${kind}`,
    kind,
    display_name: kind,
    sorting: 'manual',
    collapsed: false,
    channel_ids: channelIds,
    ...overrides,
  };
}

/** The arrangement of server a1, with these categories in team t1. */
export function arranged(categories: SidebarCategory[], teamOrder: string[] = []): { a1: Sidebar } {
  return { a1: { team_order: teamOrder, teams: [{ team_id: 't1', categories }] } };
}

/** The addresses of main.ts that the panels lead to. */
export function channelRouter(page?: Component): Router {
  const component = { template: '<div />' };
  const channels = page ?? component;
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', name: 'postvak', component },
      { path: '/kanalen', name: 'channels', component: channels },
      { path: '/kanalen/:accountId/team/:team', name: 'channel-team', component: channels },
      { path: '/kanalen/:accountId/:channelId', name: 'channel', component: channels },
    ],
  });
}
