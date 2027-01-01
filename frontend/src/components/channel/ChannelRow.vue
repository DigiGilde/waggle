<!-- A channel or conversation in a panel, with what is unread in it. -->
<script setup lang="ts">
import { useRouter } from 'vue-router';

import type { AccountTarget } from '../../api/mmCompose';
import type { PostvakRowData } from '../../api/unread';
import { CHANNEL_STATE_ICON, channelKindIcon } from '../../lib/cardIcons';
import { channelRoute } from '../../lib/channelRows';
import { isPlainClick } from '../../lib/plainClick';
import UnreadCell from './UnreadCell.vue';

const props = defineProps<{
  channel: AccountTarget;
  supportingText?: string;
  /** The channel on the page beside the panel. */
  isCurrent: boolean;
  /** The channels with something unread, by rowKey. */
  unread: Map<string, PostvakRowData>;
}>();
const emit = defineEmits<{ open: [channel: AccountTarget] }>();

const router = useRouter();

function onClick(e: MouseEvent) {
  if (!isPlainClick(e)) return;
  e.preventDefault();
  emit('open', props.channel);
}
</script>

<template>
  <nldd-list-item
    :href="router.resolve(channelRoute(channel)).href"
    :current="isCurrent || undefined"
    @click="onClick"
  >
    <!-- In the place of the kind: the row has no room for a second icon. -->
    <nldd-icon-cell
      v-if="channel.muted"
      size="20"
    >
      <nldd-icon
        :icon="CHANNEL_STATE_ICON.muted"
        color="secondary"
        role="img"
        aria-hidden="false"
        aria-label="Gedempt"
      />
    </nldd-icon-cell>
    <nldd-icon-cell
      v-else
      size="20"
      :icon="channelKindIcon(channel.channel_type)"
    />
    <nldd-spacer-cell size="12" />
    <nldd-text-cell
      min-width="0"
      :text="channel.display_name"
      :supporting-text="supportingText"
    />
    <UnreadCell
      :channels="[channel]"
      :unread="unread"
    />
  </nldd-list-item>
</template>
