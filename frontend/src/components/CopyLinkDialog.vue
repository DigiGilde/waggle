<!-- Shows a Mattermost link the browser refused to copy, so it can be selected
     by hand. App-global: the menu or popover that asked for it is gone by then. -->
<script setup lang="ts">
import { ref } from 'vue';

import { useUncopiedLink } from '../stores/copyLink';
import Modal from './Modal.vue';

const { link, dismiss } = useUncopiedLink();
const fieldRef = ref<HTMLElement | null>(null);

function selectAll(e: Event): void {
  // The native input sits in the field's shadow root.
  const input = e.composedPath()[0];
  if (input instanceof HTMLInputElement) input.select();
}
</script>

<template>
  <Modal
    v-if="link"
    title="Kopieer link"
    :title-size="5"
    size="sm"
    @close="dismiss"
    @open="fieldRef?.focus()"
  >
    <nldd-form-field
      label="Link naar Mattermost"
      supporting-label="Je browser liet kopiëren niet toe. Selecteer de link en kopieer hem zelf."
    >
      <nldd-text-field
        ref="fieldRef"
        :value="link"
        readonly
        data-testid="uncopied-link"
        @focusin="selectAll"
      />
    </nldd-form-field>
  </Modal>
</template>
