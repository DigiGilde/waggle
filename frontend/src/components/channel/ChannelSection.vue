<!-- A category of the reader's Mattermost sidebar, as a branch in the list of a team. -->
<script setup lang="ts">
import { computed, useTemplateRef } from 'vue';

import type { AccountTarget } from '../../api/mmCompose';
import type { PostvakRowData } from '../../api/unread';
import { useMoreRows } from '../../composables/useMoreRows';
import type { ChannelSection } from '../../lib/channelGroups';
import { conversationText } from '../../lib/channelRows';
import { openSections, setSectionOpen } from '../../stores/openSections';
import ChannelRow from './ChannelRow.vue';
import UnreadCell from './UnreadCell.vue';

const props = defineProps<{
  section: ChannelSection;
  /** The channels with something unread, by rowKey. */
  unread: Map<string, PostvakRowData>;
  openChannel?: AccountTarget;
}>();
const emit = defineEmits<{ open: [channel: AccountTarget] }>();
const limit = defineModel<number>('limit', { required: true });

const branch = useTemplateRef<HTMLElement>('branch');
const channels = computed(() => props.section.items);
const { shown, showMore } = useMoreRows(channels, limit, branch);

// As in Mattermost, until it is folded or opened here.
const isOpen = computed(() => openSections.value[props.section.key] ?? !props.section.collapsed);
const hidesOpenChannel = computed(
  () => !isOpen.value && !!props.openChannel && channels.value.includes(props.openChannel),
);
</script>

<template>
  <nldd-list-item
    ref="branch"
    button
    :expanded="isOpen || undefined"
    :current="hidesOpenChannel || undefined"
    @click="setSectionOpen(section.key, !isOpen)"
  >
    <nldd-icon-cell
      size="20"
      color="secondary"
      icon="chevron-right"
      disclosure
    />
    <nldd-spacer-cell size="12" />
    <nldd-title-cell
      size="display-6"
      min-width="0"
      min-height="56px"
      :text="section.label"
    />
    <UnreadCell
      v-if="!isOpen"
      :channels="channels"
      :unread="unread"
      brief
    />
    <!-- Rendered while folded too, or the arrow keys could not open the branch.
         .stop: NLDD focuses a branch on every click that reaches it, and it would fold. -->
    <ChannelRow
      v-for="t in shown"
      :key="t.channel_id"
      slot="children"
      :channel="t"
      :supporting-text="conversationText(t)"
      :is-current="t === openChannel"
      :aria-current="t === openChannel ? 'page' : undefined"
      :unread="unread"
      @open="emit('open', $event)"
      @click.stop
    />
    <nldd-list-item
      v-if="channels.length > shown.length"
      slot="children"
      button
      @click.stop="showMore"
    >
      <nldd-spacer-cell size="32" />
      <nldd-text-cell text="Toon meer" />
    </nldd-list-item>
  </nldd-list-item>
</template>
