<!--
  The menu as a page of its own, for a screen too narrow to show it beside one.
  MenuPanel draws it: an `empty` page leaves the screen to it.
-->
<script setup lang="ts">
import { watch } from 'vue';
import { useRouter } from 'vue-router';

import { menuBesidePage } from '../stores/menuPanel';

const router = useRouter();

watch(menuBesidePage, (beside) => {
  if (!beside) return;
  if (router.options.history.state.back) router.back();
  else void router.replace({ name: 'postvak' });
}, { immediate: true });
</script>

<template>
  <nldd-page
    slot="main"
    empty
  />
</template>
