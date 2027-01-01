<!-- What you can do with a message that still has to go out: on the card and in
     Uitgaande post. -->
<script setup lang="ts">
import { ACTION_ICON } from '../../lib/cardIcons';

const emit = defineEmits<{
  edit: [];
  sendNow: [];
  cancel: [];
}>();
</script>

<template>
  <nldd-container
    layout="wrap"
    width="fit-content"
    gap="4"
  >
    <nldd-button
      size="sm"
      appearance="neutral-transparent"
      :start-icon="ACTION_ICON.edit"
      text="Bewerken"
      @click="emit('edit')"
    />
    <nldd-button
      size="sm"
      appearance="neutral-transparent"
      start-icon="media-forward-end"
      text="Verzend nu"
      @click="emit('sendNow')"
    />
    <nldd-button
      size="sm"
      appearance="neutral-transparent"
      :start-icon="ACTION_ICON.delete"
      text="Niet verzenden"
      @click="emit('cancel')"
    />
  </nldd-container>
</template>
