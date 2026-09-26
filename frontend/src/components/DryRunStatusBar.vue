<script setup lang="ts">
import { useMe } from '../api/hooks';

const me = useMe();
</script>

<template>
  <nldd-status-bar
    v-if="me.data.value?.dry_run === true"
    variant="accent"
    text="Test-modus: schrijfacties naar Mattermost zijn geblokkeerd"
    data-testid="dry-run-banner"
  />
</template>
