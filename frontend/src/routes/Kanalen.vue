<!--
  Channels and conversations: a panel with the teams, a panel with the channels
  of one, and the open channel. Which of those show follows from the address and
  from the room there is. One component for all three addresses, so what was
  typed and how far a list was opened stay while the reader goes back and forth.
-->
<script setup lang="ts">
import { computed, nextTick, ref, useTemplateRef, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';

import { useAllTargets } from '../api/mmCompose';
import ChannelsPanel from '../components/channel/ChannelsPanel.vue';
import ChannelView from '../components/channel/ChannelView.vue';
import TeamsPanel from '../components/channel/TeamsPanel.vue';
import { PAGE_SIZE } from '../components/channel/useMoreRows';
import PageBanners from '../components/PageBanners.vue';
import { useWidth } from '../composables/useWidth';
import { groupChannels } from '../lib/channelGroups';
import { channelPanes } from '../lib/channelPanes';
import { teamRoute } from '../lib/channelRows';
import { hidePanel, isPanelHidden, type PanelId } from '../stores/hiddenPanels';
import { menuBesidePage, menuHidden } from '../stores/menuPanel';
import { useSearchOverlay } from '../stores/searchOverlay';

/** With the line beside it. */
const MENU_PX = 249;

const route = useRoute();
const router = useRouter();
const targets = useAllTargets();

const picked = computed(() => {
  if (route.name === 'channel') return 'channel';
  return route.name === 'channel-team' ? 'team' : 'nothing';
});
const accountId = computed(() => String(route.params.accountId));
const channelId = computed(() => String(route.params.channelId));

const groups = computed(() => groupChannels(targets.value.items, targets.value.accounts));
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
  if (targets.value.isLoading || targets.value.pendingAccountIds.includes(accountId.value)) return 'loading';
  return targets.value.accountErrors.some((e) => e.accountId === accountId.value) ? 'failed' : 'not-found';
});

const query = ref('');
const matchLimit = ref(PAGE_SIZE);
const channelLimits = ref<Record<string, number>>({});
const channelLimit = computed({
  get: () => channelLimits.value[openGroup.value?.key ?? ''] ?? PAGE_SIZE,
  set: (limit) => {
    if (openGroup.value) channelLimits.value[openGroup.value.key] = limit;
  },
});

const splitView = useTemplateRef<HTMLElement>('splitView');
const width = useWidth(
  splitView,
  document.documentElement.clientWidth - (menuBesidePage.value && !menuHidden.value ? MENU_PX : 0),
);
function panesWith(isHidden: (panel: PanelId) => boolean) {
  return channelPanes({
    width: width.value,
    sideBySide: menuBesidePage.value,
    picked: picked.value,
    // A channel whose team is still to be loaded gets the panel for it right away.
    hasTeam: picked.value === 'team' || (picked.value === 'channel' && ['ready', 'loading'].includes(groupState.value)),
    isHidden,
  });
}
const panes = computed(() => panesWith(isPanelHidden));
const isAlone = computed(() => !menuBesidePage.value);

// The panel before this one, unless it is in view or has a button of its own.
const TEAMS = { name: 'channels' };
const channelsParent = computed(() => {
  if (isAlone.value) return { text: 'Kanalen', to: TEAMS };
  const { shown, buttons } = panes.value;
  const canBeSeen = shown.includes('teams') || Object.values(buttons).flat().includes('teams');
  return canBeSeen ? undefined : { text: 'Teams', to: TEAMS };
});
const channelParent = computed(() => {
  if (!isAlone.value) return undefined;
  // A match in the search leads back to the search. History has no memory of its own that Vue sees change.
  void route.fullPath;
  const fromSearch = router.options.history.state.back === router.resolve(TEAMS).href;
  return openGroup.value && !fromSearch
    ? { text: openGroup.value.label, to: teamRoute(openGroup.value) }
    : { text: 'Kanalen', to: TEAMS };
});

// "/" opens the list filter elsewhere. Here the search over all channels is the filter.
const overlay = useSearchOverlay();
// One left open on the page before is not a press here.
overlay.close();
const teamsPanel = useTemplateRef('teamsPanel');
watch(
  overlay.isOpen,
  async (open) => {
    if (!open) return;
    overlay.close();
    if (!panes.value.shown.includes('teams')) {
      if (panesWith(() => false).shown.includes('teams')) hidePanel('teams', false);
      else await router.push(TEAMS);
      await nextTick();
    }
    await teamsPanel.value?.focusSearch();
  },
  { flush: 'post' },
);
</script>

<template>
  <nldd-navigation-split-view
    ref="splitView"
    slot="main"
    :class="$style.panes"
  >
    <TeamsPanel
      v-if="panes.shown.includes('teams')"
      ref="teamsPanel"
      v-model:query="query"
      v-model:limit="matchLimit"
      :targets="targets"
      :groups="groups"
      :open-group="openGroup"
      :open-channel="openChannel"
      :is-page="isAlone"
      :is-opened="picked === 'nothing'"
      :can-hide="!isAlone && picked !== 'nothing'"
      :hidden-panels="panes.buttons.teams"
    />
    <ChannelsPanel
      v-if="panes.shown.includes('channels')"
      v-model:limit="channelLimit"
      :group="openGroup"
      :state="groupState"
      :open-channel="openChannel"
      :names-server="targets.accounts.length > 1"
      :is-page="isAlone"
      :is-opened="picked === 'team'"
      :parent="channelsParent"
      :can-hide="!isAlone && picked === 'channel'"
      :hidden-panels="panes.buttons.channels"
      @retry="targets.refetch"
    />
    <template v-if="panes.shown.includes('main')">
      <!-- Keyed: going from one channel to the next reuses this route. -->
      <ChannelView
        v-if="picked === 'channel'"
        :key="`${accountId}-${channelId}`"
        :account-id="accountId"
        :channel-id="channelId"
        :parent="channelParent"
        :hidden-panels="panes.buttons.main"
      />
      <nldd-page
        v-else
        slot="main"
        landmarks="page"
      >
        <PageBanners />
        <nldd-inline-dialog
          v-if="picked === 'team' ? groupState === 'ready' : groups.length > 0"
          :text="picked === 'team' ? 'Kies een kanaal of gesprek' : 'Kies een team'"
        />
      </nldd-page>
    </template>
  </nldd-navigation-split-view>
</template>

<style module>
/* As in lib/channelPanes.ts, which decides what shows. NLDD follows. */
.panes {
  --_navigation-split-view-primary-sidebar-min-width: 248px;
  --_navigation-split-view-secondary-sidebar-min-width: 280px;
  --_navigation-split-view-main-min-width: 440px;
}
</style>
