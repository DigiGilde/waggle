<!-- The channels of one team, or the conversations on one server. -->
<script setup lang="ts">
import { computed, useTemplateRef } from 'vue';
import { useRouter, type RouteLocationRaw } from 'vue-router';

import type { AccountTarget } from '../../api/mmCompose';
import type { PostvakRowData } from '../../api/unread';
import { PAGE_SIZE, useMoreRows, useOpenRow } from '../../composables/useMoreRows';
import type { ChannelGroup } from '../../lib/channelGroups';
import { channelRoute, conversationText } from '../../lib/channelRows';
import type { PanelId } from '../../stores/hiddenPanels';
import SidePanel from '../panels/SidePanel.vue';
import ChannelRow from './ChannelRow.vue';
import ChannelSection from './ChannelSection.vue';

const props = defineProps<{
  /** Not there while it loads, and when that brought no such team. */
  group?: ChannelGroup;
  state: 'loading' | 'ready' | 'failed' | 'not-found';
  /** The channels with something unread, by rowKey. */
  unread: Map<string, PostvakRowData>;
  openChannel?: AccountTarget;
  /** Whether there is more than one server to tell apart. */
  namesServer: boolean;
  isPage: boolean;
  /** In a PanelSheet. */
  inSheet?: boolean;
  isOpened: boolean;
  parent?: { text: string; to?: RouteLocationRaw };
  canHide: boolean;
  hiddenPanels: PanelId[];
}>();
const emit = defineEmits<{
  retry: [];
  back: [];
  /** Just before it goes to a channel. */
  pick: [];
}>();
/** How many rows show, by the key of a group or section. Without one it is the first page. */
const limits = defineModel<Record<string, number>>('limits', { required: true });

const router = useRouter();
const list = useTemplateRef<HTMLElement>('list');
const channels = computed(() => props.group?.items ?? []);
const limit = computed({
  get: () => limitOf(props.group?.key ?? ''),
  set: (rows) => setLimit(props.group?.key ?? '', rows),
});
const { shown, showMore } = useMoreRows(channels, limit, list);

function limitOf(key: string): number {
  return limits.value[key] ?? PAGE_SIZE;
}
function setLimit(key: string, rows: number): void {
  limits.value = { ...limits.value, [key]: rows };
}

function goTo(t: AccountTarget) {
  emit('pick');
  // Going to where the reader is would take that page to its top.
  if (t !== props.openChannel) void router.push(channelRoute(t));
}

/** The list that holds the open channel: a section, or the team itself. */
const openPart = computed(() => {
  const { group, openChannel, isPage } = props;
  if (!group || !openChannel || isPage) return undefined;
  return group.sections?.find((s) => s.items.includes(openChannel)) ?? group;
});
useOpenRow({
  // Without its team too: that can come later than the channel itself.
  openId: () => openPart.value && props.openChannel?.channel_id,
  index: () => openPart.value?.items.indexOf(props.openChannel!) ?? -1,
  limit: computed({
    get: () => limitOf(openPart.value?.key ?? ''),
    set: (rows) => setLimit(openPart.value?.key ?? '', rows),
  }),
  list,
});
</script>

<template>
  <SidePanel
    panel="channels"
    :title="group?.label ?? 'Kanalen'"
    :supporting-text="namesServer ? group?.accountLabel : undefined"
    :place="inSheet ? 'sheet' : 'secondary-sidebar'"
    :is-page="isPage"
    :is-opened="isOpened"
    :parent="parent"
    :can-hide="canHide"
    :hidden-panels="hiddenPanels"
    @back="emit('back')"
  >
    <nldd-activity-indicator
      v-if="state === 'loading'"
      show-text
      text="Kanalen laden..."
    />
    <nldd-inline-dialog
      v-else-if="state === 'failed'"
      text="De kanalen en gesprekken konden niet worden geladen."
    >
      <nldd-button
        slot="actions"
        appearance="secondary"
        text="Opnieuw proberen"
        @click="emit('retry')"
      />
    </nldd-inline-dialog>
    <nldd-inline-dialog
      v-else-if="state === 'not-found'"
      text="Dit team is niet gevonden."
      supporting-text="Het bestaat niet meer, of je bent er geen lid van."
    />
    <template v-else-if="group">
      <nldd-list
        v-if="group.sections"
        :key="`${group.key}:sections`"
        ref="list"
        type="tree"
        :accessible-label="group.label"
        dividers="on-touch"
      >
        <ChannelSection
          v-for="s in group.sections"
          :key="s.key"
          :section="s"
          :unread="unread"
          :open-channel="openChannel"
          :limit="limitOf(s.key)"
          @update:limit="setLimit(s.key, $event)"
          @open="goTo"
        />
      </nldd-list>
      <nldd-list
        v-else
        :key="group.key"
        ref="list"
        type="navigation"
        :accessible-label="group.label"
        dividers="on-touch"
      >
        <ChannelRow
          v-for="t in shown"
          :key="t.channel_id"
          :channel="t"
          :supporting-text="conversationText(t)"
          :is-current="t === openChannel"
          :unread="unread"
          @open="goTo"
        />
      </nldd-list>
      <nldd-container
        v-if="!group.sections && channels.length > shown.length"
        horizontal-alignment="center"
      >
        <nldd-button
          appearance="secondary"
          text="Toon meer"
          @click="showMore"
        />
      </nldd-container>
    </template>
  </SidePanel>
</template>
