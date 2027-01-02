<script setup lang="ts">
import MmStatusBanner from './MmStatusBanner.vue';
import PageSection from './PageSection.vue';
import ReleaseNotesBanner from './ReleaseNotesBanner.vue';
import SendProblemsBanner from './SendProblemsBanner.vue';
</script>

<template>
  <PageSection>
    <MmStatusBanner />
    <SendProblemsBanner />
    <ReleaseNotesBanner />
  </PageSection>
</template>
