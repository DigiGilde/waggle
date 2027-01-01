<!--
  The teams and the channels of one over the page, on any page: the menu leads
  to them too. They go on to each other without leaving that page.
-->
<script setup lang="ts">
import { computed, ref } from 'vue';

import type { ChannelGroup } from '../../lib/channelGroups';
import { closeSheet, sheetPanel, showInSheet } from '../../stores/panelSheet';
import ChannelsPanel from './ChannelsPanel.vue';
import TeamsPanel from './TeamsPanel.vue';
import { useChannelGroups } from './useChannelGroups';
import { PAGE_SIZE } from '../../composables/useMoreRows';

const { targets, unread, groups, arranging, openChannel, openGroup, groupState } = useChannelGroups();

const query = ref('');
const matchLimit = ref(PAGE_SIZE);
const channelLimits = ref<Record<string, number>>({});
const pickedKey = ref<string>();
const group = computed(() => groups.value.find((g) => g.key === pickedKey.value) ?? openGroup.value);

function showTeam({ key }: ChannelGroup): void {
  pickedKey.value = key;
  channelLimits.value = {};
  void showInSheet('channels');
}
function backToTeams(): void {
  void showInSheet('teams', `[data-group="${CSS.escape(group.value?.key ?? '')}"]`);
}
</script>

<template>
  <!-- Hidden and not gone, so its list is where it was on the way back. -->
  <TeamsPanel
    v-model:query="query"
    v-model:limit="matchLimit"
    in-sheet
    :hidden="sheetPanel !== 'teams' || undefined"
    :targets="targets"
    :groups="groups"
    :arranging="arranging"
    :unread="unread"
    :open-group="group"
    :open-channel="openChannel"
    :is-page="false"
    :is-opened="false"
    :parent="{ text: 'Menu' }"
    :can-hide="false"
    :hidden-panels="[]"
    @team="showTeam"
    @back="showInSheet('menu')"
    @pick="closeSheet()"
  />
  <ChannelsPanel
    v-if="sheetPanel === 'channels'"
    v-model:limits="channelLimits"
    in-sheet
    :group="group"
    :state="group ? 'ready' : groupState"
    :unread="unread"
    :open-channel="openChannel"
    :names-server="targets.accounts.length > 1"
    :is-page="false"
    :is-opened="false"
    :parent="{ text: 'Teams' }"
    :can-hide="false"
    :hidden-panels="[]"
    @retry="targets.refetch"
    @back="backToTeams"
    @pick="closeSheet()"
  />
</template>
