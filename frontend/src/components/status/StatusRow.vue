<!-- One status in a list on the Status page. Without an emoji there is no status, only a line. -->
<script setup lang="ts">
import { computed } from 'vue';

import { ACTION_ICON } from '../../lib/cardIcons';
import StatusEmoji from './StatusEmoji.vue';

const props = defineProps<{
  /** null when the server shows no status. */
  emoji: string | null;
  text: string;
  accountId: string;
  /** The period, or why there is nothing to show. */
  line: string;
  warning?: string;
  tag?: string;
  /** Names the server, for a row without a status that can get one. */
  setLabel?: string;
  noTooltips?: boolean;
  editLabel: string;
  removeLabel: string;
}>();

const emit = defineEmits<{ edit: []; remove: []; set: [] }>();

const name = computed(() => props.text || (props.emoji ?? '').replaceAll('_', ' '));
</script>

<template>
  <nldd-list-item :class="$style.row">
    <template v-if="emoji !== null">
      <nldd-cell
        width="36px"
        divider-start
      >
        <StatusEmoji
          :name="emoji"
          :account-id="accountId"
        />
      </nldd-cell>
      <nldd-text-cell>
        <p>{{ text || 'Alleen een emoji' }}</p>
        <p slot="supporting-text">
          {{ line }}
        </p>
        <nldd-tag
          v-if="tag"
          slot="supporting-text"
          color="warning"
          size="sm"
          :text="tag"
        />
        <p
          v-if="warning"
          slot="supporting-text"
        >
          {{ warning }}
        </p>
      </nldd-text-cell>
      <nldd-cell>
        <nldd-tooltip
          :text="editLabel"
          :timing="noTooltips ? 'never' : 'delay'"
        >
          <nldd-icon-button
            :icon="ACTION_ICON.edit"
            size="sm"
            appearance="neutral-transparent"
            :accessible-label="`${editLabel}: ${name}`"
            tooltip-timing="never"
            @click="emit('edit')"
          />
        </nldd-tooltip>
      </nldd-cell>
      <nldd-cell>
        <nldd-tooltip
          :text="removeLabel"
          :timing="noTooltips ? 'never' : 'delay'"
        >
          <nldd-icon-button
            :icon="ACTION_ICON.delete"
            size="sm"
            appearance="neutral-transparent"
            :accessible-label="`${removeLabel}: ${name}`"
            tooltip-timing="never"
            @click="emit('remove')"
          />
        </nldd-tooltip>
      </nldd-cell>
    </template>
    <template v-else>
      <nldd-text-cell :text="line" />
      <nldd-cell v-if="setLabel">
        <nldd-button
          appearance="secondary"
          size="sm"
          text="Status instellen"
          :accessible-label="`Status instellen: ${setLabel}`"
          @click="emit('set')"
        />
      </nldd-cell>
    </template>
  </nldd-list-item>
</template>

<style module>
/* NLDD draws a line below the last row too. */
.row:last-child {
  --context-list-divider-display: none;
}
</style>
