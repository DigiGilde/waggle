<!--
  Channels and conversations: a panel with the teams, a panel with the channels
  of one, and the open channel. Which of those show follows from the address and
  from the room there is. One component for all three addresses, so what was
  typed and how far a list was opened stay while the reader goes back and forth.
-->
<script setup lang="ts">
import { computed, nextTick, ref, useTemplateRef, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';

import { anchorFromQuery } from '../api/channels';
import { rowKey } from '../api/unread';
import ChannelsPanel from '../components/channel/ChannelsPanel.vue';
import ChannelView from '../components/channel/ChannelView.vue';
import TeamsPanel from '../components/channel/TeamsPanel.vue';
import { useChannelGroups } from '../components/channel/useChannelGroups';
import PageBanners from '../components/PageBanners.vue';
import { PAGE_SIZE } from '../composables/useMoreRows';
import { useWidth } from '../composables/useWidth';
import { channelPanes } from '../lib/channelPanes';
import { hidePanel, isPanelHidden, type PanelId } from '../stores/hiddenPanels';
import { menuBesidePage, widthBesideMenu } from '../stores/menuPanel';
import { useSearchOverlay } from '../stores/searchOverlay';

const route = useRoute();
const router = useRouter();
const { targets, unread, picked, accountId, channelId, groups, arranging, openChannel, openGroup, groupState } = useChannelGroups();
const anchorId = computed(() => anchorFromQuery(route.query.bericht));

const query = ref('');
const matchLimit = ref(PAGE_SIZE);
/** How far the list of each team or section was opened. */
const channelLimits = ref<Record<string, number>>({});

const splitView = useTemplateRef<HTMLElement>('splitView');
const width = useWidth(splitView, widthBesideMenu());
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

/** What stands beside the channel where there is room. */
const sheetPanel = computed<PanelId | undefined>(() => {
  if (!isAlone.value) return undefined;
  return ['ready', 'loading'].includes(groupState.value) ? 'channels' : 'teams';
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
      :arranging="arranging"
      :unread="unread"
      :open-group="openGroup"
      :open-channel="openChannel"
      :is-page="isAlone"
      :is-opened="picked === 'nothing'"
      :can-hide="!isAlone && picked !== 'nothing'"
      :hidden-panels="panes.buttons.teams"
    />
    <ChannelsPanel
      v-if="panes.shown.includes('channels')"
      v-model:limits="channelLimits"
      :group="openGroup"
      :state="groupState"
      :unread="unread"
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
      <!-- Keyed: going from one channel to the next, or to another message in
           the same one, reuses this route. -->
      <ChannelView
        v-if="picked === 'channel'"
        :key="`${accountId}-${channelId}-${anchorId ?? ''}`"
        :account-id="accountId"
        :channel-id="channelId"
        :anchor-id="anchorId"
        :unread="unread.get(rowKey({ accountId, channel_id: channelId }))"
        :hidden-panels="panes.buttons.main"
        :sheet-panel="sheetPanel"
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
