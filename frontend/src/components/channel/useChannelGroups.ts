import { computed } from 'vue';
import { useRoute } from 'vue-router';

import { useAllTargets, useSidebars } from '../../api/mmCompose';
import { rowKey, useUnread } from '../../api/unread';
import { groupChannels } from '../../lib/channelGroups';

/** What the panels with teams and channels list, and what of that the address has open. */
export function useChannelGroups() {
  const route = useRoute();
  const allTargets = useAllTargets();
  const sidebars = useSidebars(() => allTargets.value.accounts.map((a) => a.id));
  const targets = computed(() => ({
    ...allTargets.value,
    refetch: () => {
      allTargets.value.refetch();
      sidebars.value.retryFailed();
    },
  }));
  const unreadState = useUnread();
  const unread = computed(() => new Map(unreadState.value.rows.map((row) => [rowKey(row), row])));

  const picked = computed(() => {
    if (route.name === 'channel') return 'channel';
    return route.name === 'channel-team' ? 'team' : 'nothing';
  });
  const accountId = computed(() => String(route.params.accountId));
  const channelId = computed(() => String(route.params.channelId));

  // Drawn before its arrangement is there, a server would reorder under the reader.
  const arranging = computed(() =>
    targets.value.accounts.map((a) => a.id).filter((id) => sidebars.value.byAccount[id] === 'loading'),
  );
  const groups = computed(() =>
    groupChannels(
      targets.value.items.filter((t) => !arranging.value.includes(t.accountId)),
      targets.value.accounts,
      sidebars.value.byAccount,
    ),
  );
  const openChannel = computed(() =>
    picked.value === 'channel'
      ? targets.value.items.find((t) => t.accountId === accountId.value && t.channel_id === channelId.value)
      : undefined,
  );
  const openGroup = computed(() => {
    if (picked.value === 'team') return groups.value.find((g) => g.key === `${accountId.value}:${String(route.params.team)}`);
    return openChannel.value && groups.value.find((g) => g.items.includes(openChannel.value!));
  });
  const groupState = computed(() => {
    if (openGroup.value) return 'ready';
    const pending = [...targets.value.pendingAccountIds, ...arranging.value];
    if (targets.value.isLoading || pending.includes(accountId.value)) return 'loading';
    return targets.value.accountErrors.some((e) => e.accountId === accountId.value) ? 'failed' : 'not-found';
  });

  return { targets, unread, picked, accountId, channelId, groups, arranging, openChannel, openGroup, groupState };
}
