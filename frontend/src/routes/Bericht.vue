<!-- A saved message as a page of its own, opened from a page that is not about cards. -->
<script setup lang="ts">
import { computed } from 'vue';
import { useRoute, useRouter } from 'vue-router';

import CardPage from '../components/cards/CardPage.vue';
import { openMessageId, pageOf } from '../lib/messageRoute';

const route = useRoute();
const router = useRouter();
const cardId = computed(() => openMessageId(route));
const parent = computed(() => {
  const to = router.resolve({ name: pageOf(route) });
  return { text: to.meta.title!, to };
});
</script>

<template>
  <CardPage
    v-if="cardId"
    :key="cardId"
    :card-id="cardId"
    :parent="parent"
    :open-at-notes="pageOf(route) === 'search'"
  />
</template>
