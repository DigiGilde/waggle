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
import PanelSheet from '../components/panels/PanelSheet.vue';
import { useWidth } from '../composables/useWidth';
import { groupChannels, type ChannelGroup } from '../lib/channelGroups';
import { channelPanes } from '../lib/channelPanes';
import { hidePanel, isPanelHidden, type PanelId } from '../stores/hiddenPanels';
import { menuBesidePage, widthBesideMenu } from '../stores/menuPanel';
import { useSearchOverlay } from '../stores/searchOverlay';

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
function limitOf(group: () => ChannelGroup | undefined) {
  return computed({
    get: () => channelLimits.value[group()?.key ?? ''] ?? PAGE_SIZE,
    set: (limit) => {
      const key = group()?.key;
      if (key) channelLimits.value[key] = limit;
    },
  });
}
const channelLimit = limitOf(() => openGroup.value);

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

// On a narrow screen the panels come over a channel, which stays as it was.
const isSheetOpen = ref(false);
const sheetStep = ref<'teams' | 'channels'>('channels');
const pickedKey = ref<string>();
const sheetGroup = computed(() => groups.value.find((g) => g.key === pickedKey.value) ?? openGroup.value);
const sheetLimit = limitOf(() => sheetGroup.value);
const sheetPanel = computed<PanelId | undefined>(() => {
  if (!isAlone.value || picked.value !== 'channel') return undefined;
  return ['ready', 'loading'].includes(groupState.value) ? 'channels' : 'teams';
});
function openSheet() {
  pickedKey.value = undefined;
  sheetStep.value = sheetPanel.value === 'teams' ? 'teams' : 'channels';
  isSheetOpen.value = true;
}
/** On to the other panel in the sheet, with focus on that row, or on the panel without it. */
async function showStep(step: 'teams' | 'channels', row?: string) {
  sheetStep.value = step;
  await nextTick();
  const panel = document.querySelector<HTMLElement>('nldd-sheet > nldd-page:not([hidden])');
  const target = row && panel?.querySelector<HTMLElement>(row);
  (target || panel)?.focus({ focusVisible: false });
}
async function showTeam(group: ChannelGroup) {
  pickedKey.value = group.key;
  await showStep('channels');
}
async function backToTeams() {
  await showStep('teams', `[data-group="${CSS.escape(sheetGroup.value?.key ?? '')}"]`);
}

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
    <PanelSheet
      v-if="sheetPanel"
      v-model:open="isSheetOpen"
      label="Kanalen"
    >
      <TeamsPanel
        v-model:query="query"
        v-model:limit="matchLimit"
        in-sheet
        :hidden="sheetStep !== 'teams' || undefined"
        :targets="targets"
        :groups="groups"
        :open-group="openGroup"
        :open-channel="openChannel"
        :is-page="false"
        :is-opened="false"
        :can-hide="false"
        :hidden-panels="[]"
        @team="showTeam"
        @pick="isSheetOpen = false"
      />
      <!-- Keyed: another team starts at the top of its list. -->
      <ChannelsPanel
        :key="sheetGroup?.key"
        v-model:limit="sheetLimit"
        in-sheet
        :hidden="sheetStep !== 'channels' || undefined"
        :group="sheetGroup"
        :state="sheetGroup ? 'ready' : groupState"
        :open-channel="openChannel"
        :names-server="targets.accounts.length > 1"
        :is-page="false"
        :is-opened="false"
        :parent="{ text: 'Teams' }"
        :can-hide="false"
        :hidden-panels="[]"
        @retry="targets.refetch"
        @back="backToTeams"
        @pick="isSheetOpen = false"
      />
    </PanelSheet>
    <template v-if="panes.shown.includes('main')">
      <!-- Keyed: going from one channel to the next reuses this route. -->
      <ChannelView
        v-if="picked === 'channel'"
        :key="`${accountId}-${channelId}`"
        :account-id="accountId"
        :channel-id="channelId"
        :hidden-panels="panes.buttons.main"
        :sheet-panel="sheetPanel"
        @open-sheet="openSheet"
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
