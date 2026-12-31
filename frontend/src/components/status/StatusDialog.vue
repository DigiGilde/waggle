<script setup lang="ts">
import { computed, ref } from 'vue';

import type { AccountStatusResponse } from '../../types/api';
import Modal from '../Modal.vue';
import type { StatusDraft } from './statusDraft';
import StatusForm from './StatusForm.vue';

const props = defineProps<{ draft: StatusDraft; accounts: AccountStatusResponse[] }>();
const emit = defineEmits<{ close: [] }>();

const form = ref<InstanceType<typeof StatusForm> | null>(null);

const title = computed(() => {
  if (props.draft.id || props.draft.emoji || props.draft.text) return 'Status wijzigen';
  return props.draft.beginFixed ? 'Status instellen' : 'Status plannen';
});
</script>

<template>
  <Modal
    :title="title"
    size="sm"
    @close="emit('close')"
  >
    <StatusForm
      ref="form"
      :draft="draft"
      :accounts="accounts"
      @saved="emit('close')"
    />
    <template #actions>
      <nldd-button-group orientation="horizontal">
        <nldd-button
          appearance="primary"
          :text="form?.saveText"
          :loading="form?.busy || undefined"
          @click="form?.save()"
        />
        <nldd-button
          appearance="secondary"
          text="Annuleren"
          @click="emit('close')"
        />
      </nldd-button-group>
    </template>
  </Modal>
</template>
