<script setup lang="ts">
import { computed } from 'vue';

import { useUnread } from '../api/unread';
import { splitUnreadByPage } from '../lib/unreadPages';
import PageShell from '../components/PageShell.vue';
import TopNav from '../components/topnav/TopNav.vue';
import UnreadListView from '../components/postvak/UnreadListView.vue';

const unread = useUnread();
const rows = computed(() => splitUnreadByPage(unread.value.rows).meelezen);
</script>

<template>
  <PageShell>
    <template #nav>
      <TopNav :show-search="false" />
    </template>
    <nldd-title
      size="display-3"
      class="page-column"
    >
      <h1>Meelezen</h1>
    </nldd-title>

    <UnreadListView
      :unread="unread"
      :rows="rows"
      empty-text="Alles gelezen"
      empty-supporting-text="Niets om mee te lezen."
      accessible-label="Meelezen"
    />
  </PageShell>
</template>
