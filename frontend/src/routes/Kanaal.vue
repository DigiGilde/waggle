<script setup lang="ts">
import { computed } from 'vue';
import { useRoute } from 'vue-router';

import ChannelView from '../components/channel/ChannelView.vue';

const route = useRoute();
const accountId = computed(() => String(route.params.accountId));
const channelId = computed(() => String(route.params.channelId));
</script>

<template>
  <!-- Keyed: going from one channel to the next reuses this route. -->
  <ChannelView
    :key="`${accountId}-${channelId}`"
    :account-id="accountId"
    :channel-id="channelId"
  />
</template>
