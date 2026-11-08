<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';

import { ApiError } from '../../api/client';
import { useDeleteMe, useMe } from '../../api/hooks';
import Modal from '../Modal.vue';

const me = useMe();
const deleteMe = useDeleteMe();

const userEmail = computed(() => me.data.value?.email ?? '');

const showModal = ref(false);
const understandIrreversible = ref(false);
const dataAcceptance = ref(false);
const typedEmail = ref('');
const error = ref<string | null>(null);

const firstCheckboxRef = ref<HTMLElement | null>(null);

const emailMatches = computed(() => {
  const target = userEmail.value.trim().toLowerCase();
  return target.length > 0 && typedEmail.value.trim().toLowerCase() === target;
});

// Shown on blur, not per keystroke: every address is a mismatch while it is
// still being typed. Without this the submit button is simply disabled and
// nothing says why.
const emailBlurred = ref(false);
const emailError = computed(() =>
  emailBlurred.value && typedEmail.value.trim() !== '' && !emailMatches.value
    ? 'Dit is niet het e-mailadres van je account.'
    : null,
);
// `undefined` rather than `false`: on an element that has not upgraded yet Vue
// writes the attribute, and form-field reads it with hasAttribute(), for which
// the string "false" is true.
const emailInvalid = computed(() => !!emailError.value || undefined);

const canSubmit = computed(
  () =>
    understandIrreversible.value &&
    dataAcceptance.value &&
    emailMatches.value &&
    !deleteMe.isPending.value,
);

function onEmailInput(e: CustomEvent<{ value: string }>) {
  typedEmail.value = e.detail.value;
  emailBlurred.value = false;
}

function openModal() {
  understandIrreversible.value = false;
  dataAcceptance.value = false;
  typedEmail.value = '';
  emailBlurred.value = false;
  error.value = null;
  showModal.value = true;
}

function closeModal() {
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

// Move keyboard-focus to the first checkbox so the user lands inside the
// destructive flow (WCAG 2.4.3) rather than on the dialog's close button,
// which is what showModal() would pick.
watch(showModal, async (open) => {
  if (!open) return;
  await nextTick();
  // Two shadow roots deep: nldd-checkbox-field wraps nldd-checkbox, and only
  // that inner element owns the native input. Neither exposes focus() or
  // delegatesFocus, and each schedules its first update on its own microtask,
  // so both updateComplete awaits are needed before the roots exist. Those
  // awaits also put this after Modal's own show().
  type LitHost = HTMLElement & { updateComplete?: Promise<unknown> };
  const host = firstCheckboxRef.value as LitHost | null;
  if (host?.updateComplete) await host.updateComplete;
  const inner = host?.shadowRoot?.querySelector('nldd-checkbox') as LitHost | null;
  if (inner?.updateComplete) await inner.updateComplete;
  inner?.shadowRoot?.querySelector<HTMLInputElement>('input[type="checkbox"]')?.focus();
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
        appearance="destructive"
        text="Account verwijderen"
        :disabled="!userEmail"
        @click="openModal"
      />
    </nldd-button-group>

    <Modal
      v-if="showModal"
      title="Weet je het zeker?"
      accessible-label="Account verwijderen bevestigen"
      @close="closeModal"
    >
      <nldd-container
        layout="stack"
        gap="16"
        :class="$style.modalBody"
      >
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
          <!-- focusout, not blur: blur does not bubble, so it never crosses
               out of the text field's shadow root. -->
          <nldd-text-field
            id="confirm-email"
            type="email"
            autocomplete="off"
            no-spellcheck
            :value="typedEmail"
            :invalid="emailInvalid"
            :unmet="emailInvalid && 'confirm-email-error'"
            :placeholder="userEmail"
            @input="onEmailInput"
            @focusout="emailBlurred = true"
          />
          <nldd-validation-list>
            <nldd-validation-item id="confirm-email-error">
              {{ emailError }}
            </nldd-validation-item>
          </nldd-validation-list>
        </nldd-form-field>

        <nldd-banner
          v-if="error"
          variant="critical"
          :text="error"
        />
      </nldd-container>

      <template #actions>
        <nldd-button
          appearance="neutral-tinted"
          text="Account houden"
          :disabled="deleteMe.isPending.value"
          @click="closeModal"
        />
        <nldd-button
          appearance="destructive"
          text="Verwijder definitief"
          :loading="deleteMe.isPending.value"
          :disabled="!canSubmit"
          @click="onConfirm"
        />
        <span
          v-if="deleteMe.isPending.value"
          class="visually-hidden"
          role="status"
        >
          Account wordt verwijderd, een moment geduld.
        </span>
      </template>
    </Modal>
  </div>
</template>

<style module>
.body {
  margin: 0;
}

.modalBody {
  width: 100%;
  text-align: left;
}

.modalLead {
  margin: 0;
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

</style>
