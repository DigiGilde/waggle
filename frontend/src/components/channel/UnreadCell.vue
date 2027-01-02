<!--
  How much is unread in a channel, or in the channels of a team. Badges for what
  the Postvak shows, a plain number when there is only something on Meelezen.
-->
<script setup lang="ts">
import { computed } from 'vue';

import type { AccountTarget } from '../../api/mmCompose';
import { rowKey, type PostvakRowData } from '../../api/unread';
import { isOnPostvak } from '../../lib/unreadPages';
import UnreadBadges from '../UnreadBadges.vue';

const props = defineProps<{
  channels: AccountTarget[];
  /** The channels with something unread, by rowKey. */
  unread: Map<string, PostvakRowData>;
  /** Only the number that matters most, in a row with little room. */
  brief?: boolean;
}>();

const rows = computed(() => props.channels.flatMap((t) => props.unread.get(rowKey(t)) ?? []));
const onPostvak = computed(() => rows.value.filter(isOnPostvak));
const mentions = computed(() => sum(onPostvak.value, 'mention_count'));

function sum(rows: PostvakRowData[], field: 'unread_count' | 'mention_count'): number {
  return rows.reduce((total, row) => total + row[field], 0);
}
</script>

<template>
  <nldd-cell v-if="onPostvak.length > 0">
    <nldd-container
      layout="row"
      width="fit-content"
      gap="4"
    >
      <UnreadBadges
        :unread="brief && mentions ? 0 : sum(onPostvak, 'unread_count')"
        :mentions="mentions"
      />
    </nldd-container>
  </nldd-cell>
  <nldd-text-cell
    v-else-if="rows.length > 0"
    width="fit-content"
    color="secondary"
  >
    <p>{{ sum(rows, 'unread_count') }}<nldd-visually-hidden> ongelezen</nldd-visually-hidden></p>
  </nldd-text-cell>
</template>
