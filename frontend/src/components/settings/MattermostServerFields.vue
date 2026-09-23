<!--
  The two fields that say which server this is: its base URL and the name the
  user gives it. The token is not one of them - it is a credential, it differs
  per form (label, placeholder, onboarding hint), and it stays inline.

  Both forms in AccountPanel render this. Error wiring is the reason it is a
  component: a validation item is invisible unless the input carries both
  `invalid` and an `unmet` naming the item's id, and a mistake in either half
  renders nothing at all, without a warning.
-->
<script setup lang="ts">
import { computed } from 'vue';

import type { AccountErrorField } from '../../lib/accountErrors';

const props = defineProps<{
  /** Keeps the error-text ids unique when both forms are on the page. */
  idPrefix: string;
  baseUrl: string;
  label: string;
  errorField: AccountErrorField;
  errorMessage: string | null;
}>();

defineEmits<{
  'update:baseUrl': [value: string];
  'update:label': [value: string];
}>();

const baseUrlErrorId = `${props.idPrefix}-baseurl-error`;

// `undefined` rather than `false`: on an element that has not upgraded yet Vue
// writes the attribute, and form-field reads it with hasAttribute(), for which
// the string "false" is true.
const baseUrlInvalid = computed(() => props.errorField === 'baseUrl' || undefined);
</script>

<template>
  <nldd-form-field
    label="Basis-URL"
    :optional="true"
  >
    <nldd-text-field
      :value="baseUrl"
      :invalid="baseUrlInvalid"
      :unmet="baseUrlInvalid && baseUrlErrorId"
      placeholder="https://digilab.overheid.nl/chat"
      autocomplete="off"
      @input="(e: CustomEvent<{ value: string }>) => $emit('update:baseUrl', e.detail.value)"
    />
    <nldd-validation-list>
      <nldd-validation-item :id="baseUrlErrorId">
        {{ errorField === 'baseUrl' ? errorMessage : '' }}
      </nldd-validation-item>
    </nldd-validation-list>
  </nldd-form-field>

  <nldd-form-field
    label="Label"
    :optional="true"
  >
    <nldd-text-field
      :value="label"
      placeholder="bijv. Werk of Digilab"
      autocomplete="off"
      @input="(e: CustomEvent<{ value: string }>) => $emit('update:label', e.detail.value)"
    />
  </nldd-form-field>
</template>
