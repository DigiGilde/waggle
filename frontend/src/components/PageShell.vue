<script setup lang="ts">
import ReleaseNotesBanner from './ReleaseNotesBanner.vue';
</script>

<template>
  <div class="page-shell">
    <nldd-skip-link text="Direct naar de inhoud">
      <slot name="nav" />
    </nldd-skip-link>
    <main>
      <ReleaseNotesBanner />
      <slot />
    </main>
  </div>
</template>
