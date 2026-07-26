<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';

import { ApiError } from '../../api/client';
import { useDeleteMe, useMe } from '../../api/hooks';

const me = useMe();
const deleteMe = useDeleteMe();

const userEmail = computed(() => me.data.value?.email ?? '');

const showModal = ref(false);
const understandIrreversible = ref(false);
const dataAcceptance = ref(false);
const typedEmail = ref('');
const error = ref<string | null>(null);

type DialogEl = HTMLElement & {
  show(): void;
  hide(): void;
  updateComplete?: Promise<unknown>;
};
const dialogRef = ref<DialogEl | null>(null);
const firstCheckboxRef = ref<HTMLElement | null>(null);

const emailMatches = computed(() => {
  const target = userEmail.value.trim().toLowerCase();
  return target.length > 0 && typedEmail.value.trim().toLowerCase() === target;
});

const canSubmit = computed(
  () =>
    understandIrreversible.value &&
    dataAcceptance.value &&
    emailMatches.value &&
    !deleteMe.isPending.value,
);

function openModal() {
  understandIrreversible.value = false;
  dataAcceptance.value = false;
  typedEmail.value = '';
  error.value = null;
  showModal.value = true;
}

function closeModal() {
  dialogRef.value?.hide();
  showModal.value = false;
}

async function onConfirm() {
  if (!canSubmit.value || deleteMe.isPending.value) return;
  error.value = null;
  try {
    const result = await deleteMe.mutateAsync({ confirmation: typedEmail.value.trim() });
    // Full reload so the cookie clear takes effect everywhere; redirect via
    // Keycloak end-session when available so the SSO session also goes.
    // Backend points the post_logout_redirect_uri at /account-verwijderd;
    // synthetic-dev (no OIDC session) falls back to the same page directly.
    const target = result.logout_url ?? '/account-verwijderd';
    window.location.href = target;
  } catch (e) {
    error.value =
      e instanceof ApiError
        ? ((e.body as { detail?: string } | null)?.detail ??
          (e.body as { title?: string } | null)?.title ??
          e.message)
        : 'Verwijderen mislukt';
  }
}

// nldd-modal-dialog renders into the top-layer only when show() is called
// imperatively. The `open` attribute alone keeps the host hidden, so we wait
// for v-if to mount the dialog then call show() ourselves. After show(),
// move keyboard-focus to the first checkbox so the user lands inside the
// destructive flow (WCAG 2.4.3) instead of on whatever the dialog defaults
// to (often the close-X button).
watch(showModal, async (open) => {
  if (!open) return;
  await nextTick();
  const el = dialogRef.value;
  if (!el) return;
  if (el.updateComplete) await el.updateComplete;
  el.show();
  await nextTick();
  const checkboxHost = firstCheckboxRef.value as HTMLElement | null;
  const checkbox = checkboxHost?.shadowRoot?.querySelector<HTMLInputElement>('input[type="checkbox"]');
  checkbox?.focus();
});
</script>

<template>
  <div>
    <p :class="$style.body">
      Verwijdert alles: je opgeslagen Mattermost-berichten, notities, concept-reacties, geplande
      berichten met bijlagen, je Mattermost-koppeling en alle instellingen. Dit kan niet ongedaan
      worden gemaakt. Exporteer hierboven eerst je data als je iets wilt bewaren.
    </p>
    <nldd-button-group orientation="horizontal">
      <nldd-button
        variant="destructive"
        text="Account verwijderen"
        :disabled="!userEmail"
        @click="openModal"
      />
    </nldd-button-group>

    <nldd-modal-dialog
      v-if="showModal"
      ref="dialogRef"
      :class="$style.dialog"
      accessible-label="Account verwijderen bevestigen"
      @close="closeModal"
    >
      <div :class="$style.modalBody">
        <nldd-title :size="3">
          <h2>Weet je het zeker?</h2>
        </nldd-title>
        <p :class="$style.modalLead">
          Je werkruimte met alle opgeslagen berichten, notities en geplande berichten wordt
          onherroepelijk verwijderd.
        </p>

        <fieldset :class="$style.consentGroup">
          <legend class="visually-hidden">Bevestig verwijdering</legend>
          <nldd-checkbox-field
            ref="firstCheckboxRef"
            label="Ik begrijp dat dit niet ongedaan kan worden gemaakt."
            :checked="understandIrreversible"
            @change="(e: Event) => understandIrreversible = (e as CustomEvent<{ checked: boolean }>).detail?.checked ?? (e.target as HTMLInputElement).checked"
          />
          <nldd-checkbox-field
            label="Ik heb mijn data geëxporteerd of accepteer dat alles weg gaat."
            :checked="dataAcceptance"
            @change="(e: Event) => dataAcceptance = (e as CustomEvent<{ checked: boolean }>).detail?.checked ?? (e.target as HTMLInputElement).checked"
          />
        </fieldset>

        <nldd-form-field
          label="Typ je e-mailadres ter bevestiging:"
          :supporting-label="userEmail"
        >
          <nldd-text-field
            id="confirm-email"
            type="email"
            autocomplete="off"
            spellcheck="false"
            :value="typedEmail"
            :placeholder="userEmail"
            @input="(e: CustomEvent<{ value: string }>) => typedEmail = e.detail.value"
          />
        </nldd-form-field>

        <div v-if="error" :class="$style.error" role="alert">
          <nldd-icon name="exclamation-triangle" size="16" aria-hidden="true" />
          <span>{{ error }}</span>
        </div>
      </div>

      <nldd-button
        slot="actions"
        variant="neutral-tinted"
        text="Annuleren"
        :disabled="deleteMe.isPending.value"
        @click="closeModal"
      />
      <nldd-button
        slot="actions"
        variant="destructive"
        text="Verwijder definitief"
        :loading="deleteMe.isPending.value"
        :disabled="!canSubmit"
        @click="onConfirm"
      />
      <span v-if="deleteMe.isPending.value" class="visually-hidden" role="status">
        Account wordt verwijderd, een moment geduld.
      </span>
    </nldd-modal-dialog>
  </div>
</template>

<style module>
.body {
  color: var(--semantics-content-color);
  margin: 0;
}

.dialog {
  --semantics-overlays-corner-radius: var(--primitives-corner-radius-md);
}

.modalBody {
  display: flex;
  flex-direction: column;
  gap: var(--primitives-space-16);
  width: 100%;
  text-align: left;
}

.modalLead {
  margin: 0;
  color: var(--semantics-content-color);
}

/* Reset native fieldset chrome - we use it purely for accessible-grouping
 * (the visually-hidden legend gives screen readers context for the two
 * checkboxes); visually it should look like a flex-column of fields. */
.consentGroup {
  border: 0;
  padding: 0;
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: var(--primitives-space-16);
}

.error {
  display: flex;
  align-items: flex-start;
  gap: var(--primitives-space-8);
  margin: 0;
  padding: var(--primitives-space-8) var(--primitives-space-12);
  background: var(--color-danger-bg);
  color: var(--semantics-content-critical-color);
  border-radius: var(--primitives-corner-radius-sm);
}
</style>
