<!-- The channels of one team, or the conversations on one server. -->
<script setup lang="ts">
import { computed, useTemplateRef } from 'vue';
import { useRouter, type RouteLocationRaw } from 'vue-router';

import type { AccountTarget } from '../../api/mmCompose';
import type { PostvakRowData } from '../../api/unread';
import { useMoreRows, useOpenRow } from '../../composables/useMoreRows';
import { channelKindIcon } from '../../lib/cardIcons';
import type { ChannelGroup } from '../../lib/channelGroups';
import { channelRoute, conversationText } from '../../lib/channelRows';
import { isPlainClick } from '../../lib/plainClick';
import type { PanelId } from '../../stores/hiddenPanels';
import SidePanel from '../panels/SidePanel.vue';
import UnreadCell from './UnreadCell.vue';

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
const limit = defineModel<number>('limit', { required: true });

const router = useRouter();
const list = useTemplateRef<HTMLElement>('list');
const channels = computed(() => props.group?.items ?? []);
const { shown, showMore } = useMoreRows(channels, limit, list);

function onClick(e: MouseEvent, t: AccountTarget) {
  if (!isPlainClick(e)) return;
  e.preventDefault();
  emit('pick');
  // Going to where the reader is would take that page to its top.
  if (t !== props.openChannel) void router.push(channelRoute(t));
}

useOpenRow({
  openId: () => props.openChannel?.channel_id,
  index: () => (props.openChannel && !props.isPage ? channels.value.indexOf(props.openChannel) : -1),
  limit,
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
        :key="group.key"
        ref="list"
        type="navigation"
        :accessible-label="group.label"
        dividers="on-touch"
      >
        <nldd-list-item
          v-for="t in shown"
          :key="t.channel_id"
          :href="router.resolve(channelRoute(t)).href"
          :current="t === openChannel || undefined"
          @click="onClick($event, t)"
        >
          <nldd-icon-cell
            size="20"
            :icon="channelKindIcon(t.channel_type)"
          />
          <nldd-spacer-cell size="12" />
          <nldd-text-cell
            min-width="0"
            :text="t.display_name"
            :supporting-text="conversationText(t)"
          />
          <UnreadCell
            :channels="[t]"
            :unread="unread"
          />
        </nldd-list-item>
      </nldd-list>
      <nldd-container
        v-if="channels.length > shown.length"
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
