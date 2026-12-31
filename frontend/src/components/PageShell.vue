<script setup lang="ts">
import MmStatusBanner from './MmStatusBanner.vue';
import ReleaseNotesBanner from './ReleaseNotesBanner.vue';
import SendProblemsBanner from './SendProblemsBanner.vue';
</script>

<template>
  <nldd-page>
    <nldd-skip-link
      slot="header"
      text="Direct naar de inhoud"
    >
      <slot name="nav" />
    </nldd-skip-link>
    <MmStatusBanner />
    <SendProblemsBanner />
    <ReleaseNotesBanner />
    <slot />
  </nldd-page>
</template>
