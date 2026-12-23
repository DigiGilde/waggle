<script setup lang="ts">
import { computed } from 'vue';
import { useRoute } from 'vue-router';

import ChannelView from '../components/channel/ChannelView.vue';
import PageShell from '../components/PageShell.vue';
import TopNav from '../components/topnav/TopNav.vue';

const route = useRoute();
const accountId = computed(() => String(route.params.accountId));
const channelId = computed(() => String(route.params.channelId));
</script>

<template>
  <PageShell>
    <template #nav>
      <TopNav :show-search="false" />
    </template>
    <!-- Keyed: going from one channel to the next reuses this route. -->
    <ChannelView
      :key="`${accountId}-${channelId}`"
      :account-id="accountId"
      :channel-id="channelId"
    />
  </PageShell>
</template>
