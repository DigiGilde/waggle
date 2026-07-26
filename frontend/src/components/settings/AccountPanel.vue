<script setup lang="ts">
import { computed, ref } from 'vue';

import {
  useCreateAccount,
  useDeleteAccount,
  useMattermostAccounts,
  useTriggerAccountSync,
  useUpdateAccount,
} from '../../api/hooks';
import type { AccountStatus } from '../../types/api';
import { ApiError } from '../../api/client';
import Hint from '../hints/Hint.vue';
import { useHint } from '../../composables/useHint';

type NlddModalDialogElement = HTMLElement & {
  show(): void;
  hide(): void;
  updateComplete?: Promise<unknown>;
};

// Waggle is Mattermost-only. This panel only accepts `provider: 'mattermost'`.
defineProps<{
  provider: 'mattermost';
}>();

const emit = defineEmits<{
  connected: [];
}>();

function formatRelative(iso: string | null): string {
  if (!iso) return 'nooit';
  const then = new Date(iso).getTime();
  const diffMin = Math.round((Date.now() - then) / 60000);
  if (diffMin < 1) return 'zojuist';
  if (diffMin < 60) return `${diffMin} ${diffMin === 1 ? 'minuut' : 'minuten'} geleden`;
  const hours = Math.round(diffMin / 60);
  if (hours < 24) return `${hours} uur geleden`;
  const days = Math.round(hours / 24);
  return `${days} ${days === 1 ? 'dag' : 'dagen'} geleden`;
}

const { mattermostAccounts, isLoading } = useMattermostAccounts();
const createAccount = useCreateAccount();
const updateAccount = useUpdateAccount();
const deleteAccount = useDeleteAccount();
const syncAccount = useTriggerAccountSync();
// Which row is mid-sync, so only its button shows the pending state.
const syncingId = ref<string | null>(null);

function onSyncNow(account: AccountStatus) {
  syncingId.value = account.id;
  syncAccount.mutate(account.id, {
    onSettled: () => {
      if (syncingId.value === account.id) syncingId.value = null;
    },
  });
}

const hasAccounts = computed(() => mattermostAccounts.value.length > 0);

const tokenHint = useHint('hint.token.v1');
// Only active while the user still needs to connect their first account.
const tokenHintActive = computed(() => tokenHint.active.value && !hasAccounts.value);

// A connected server is the normal state and needs no badge. Only surface
// something when there is a problem the user must act on.
function serverWarning(account: AccountStatus): string | null {
  if (account.status === 'expired') {
    return (
      account.status_detail ||
      'Token verlopen - vervang het token om weer te synchroniseren.'
    );
  }
  if (account.status === 'error') {
    return account.status_detail || 'Verbindingsfout met deze server.';
  }
  return null;
}

// Form state. `formMode` is 'create' when adding a new server, or the id of
// the row being edited via "Token vervangen".
const formMode = ref<'create' | string | null>(null);
const token = ref('');
const baseUrl = ref('');
const label = ref('');

// First-server case: show the add-form open by default so onboarding flows
// straight into the token step. Every subsequent server: form hidden until
// the user opts in.
const showCreateForm = computed(() => formMode.value === 'create' || !hasAccounts.value);

function openCreateForm() {
  formMode.value = 'create';
  token.value = '';
  baseUrl.value = '';
  label.value = '';
  resetMutationErrors();
}

function openEditForm(account: AccountStatus) {
  formMode.value = account.id;
  token.value = '';
  baseUrl.value = account.base_url;
  label.value = account.label;
  resetMutationErrors();
}

function closeForm() {
  formMode.value = null;
  token.value = '';
  baseUrl.value = '';
  label.value = '';
  resetMutationErrors();
}

function resetMutationErrors() {
  createAccount.reset();
  updateAccount.reset();
}

const editingAccountId = computed(() =>
  formMode.value && formMode.value !== 'create' ? formMode.value : null,
);

// Collapsible help: same pattern as the collapsible section headers -
// chevron-right (closed) / chevron-down (open). Default open until at least
// one server is connected, after which it closes to keep the page calm.
const helpOpen = ref(!hasAccounts.value);

function toggleHelp() {
  helpOpen.value = !helpOpen.value;
}

// Derive login URL from the base_url currently in the form (without the
// /api/v4 suffix). Only shown when the user has entered a base_url.
const loginUrl = computed(() => {
  const url = baseUrl.value.trim();
  if (!url) return null;
  try {
    const u = new URL(url);
    return `${u.origin}${u.pathname.replace(/\/api\/v4\/?$/, '')}`.replace(/\/$/, '');
  } catch {
    return null;
  }
});

const isPending = computed(
  () => createAccount.isPending.value || updateAccount.isPending.value,
);

function handleSubmit(e: Event) {
  e.preventDefault();
  const editId = editingAccountId.value;
  if (editId) {
    // Update: at least one of token/label is required by the backend. We
    // always send a label, so the request is never "nothing to update".
    updateAccount.mutate(
      {
        id: editId,
        token: token.value || undefined,
        base_url: baseUrl.value || undefined,
        label: label.value || undefined,
      },
      {
        onSuccess: () => {
          closeForm();
        },
      },
    );
    return;
  }
  if (!token.value) return;
  createAccount.mutate(
    {
      token: token.value,
      base_url: baseUrl.value || undefined,
      label: label.value || undefined,
    },
    {
      onSuccess: () => {
        closeForm();
        emit('connected');
      },
    },
  );
}

// Disconnect-confirm modal. window.confirm() has inconsistent screen-reader
// behaviour (NVDA resets focus, VoiceOver sometimes only reads "alert"),
// can't be styled, and ignores prefers-reduced-motion - so we use the NLDD
// dialog instead. WCAG 2.1 4.1.2. NLDD's modal-dialog handles focus-trap
// and initial-focus internally via its _manageFocus helper.
const disconnectDialogRef = ref<NlddModalDialogElement | null>(null);
const disconnectTarget = ref<AccountStatus | null>(null);

async function openDisconnectDialog(account: AccountStatus) {
  disconnectTarget.value = account;
  const el = disconnectDialogRef.value;
  if (!el) return;
  if (el.updateComplete) await el.updateComplete;
  el.show();
}

function closeDisconnectDialog() {
  disconnectDialogRef.value?.hide();
}

function confirmDisconnect() {
  const target = disconnectTarget.value;
  closeDisconnectDialog();
  if (!target) return;
  deleteAccount.mutate(target.id);
}

function mutationErrorMessage(err: unknown): string | null {
  if (!err) return null;
  const status = err instanceof ApiError ? err.status : (err as { status?: number }).status;
  if (status === 422) return 'Token is ongeldig - controleer en probeer opnieuw';
  if (status === 409) return 'Deze Mattermost-server is al gekoppeld.';
  if (status === 400) return 'Geef een nieuw token of label op om bij te werken.';
  return 'Opslaan mislukt.';
}

const errorMessage = computed(() => {
  if (editingAccountId.value && updateAccount.isError.value) {
    return mutationErrorMessage(updateAccount.error.value);
  }
  if (!editingAccountId.value && createAccount.isError.value) {
    return mutationErrorMessage(createAccount.error.value);
  }
  return null;
});
</script>

<template>
  <div :class="$style.root">
    <nldd-title :size="5">
      <h3>Mattermost-servers</h3>
      <p slot="subtitle" :class="$style.meta">
        <template v-if="hasAccounts">
          Verbind een of meer Mattermost-servers om saved-berichten op te halen.
        </template>
        <template v-else>
          Nog niet verbonden - voeg een token toe om te starten.
        </template>
      </p>
    </nldd-title>

    <p v-if="isLoading" :class="$style.meta">Laden...</p>

    <ul v-else-if="hasAccounts" :class="$style.serverList">
      <li
        v-for="account in mattermostAccounts"
        :key="account.id"
        :class="$style.serverRow"
      >
        <span :class="$style.serverLabel">{{ account.label }}</span>
        <p :class="$style.serverMeta">
          <template v-if="account.username">
            <strong>{{ account.username }}</strong> &middot;
          </template>
          {{ account.base_url }}
        </p>
        <p :class="$style.serverMeta">
          Laatste sync {{ formatRelative(account.last_verified_at) }}
        </p>

        <div v-if="serverWarning(account)" :class="$style.warning" role="status">
          <nldd-icon name="exclamation-triangle" size="16" aria-hidden="true" />
          <span>{{ serverWarning(account) }}</span>
        </div>

        <nldd-button-group
          v-if="editingAccountId !== account.id"
          orientation="horizontal"
        >
          <nldd-button
            type="button"
            variant="secondary"
            text="Token vervangen"
            @click="openEditForm(account)"
          />
          <nldd-button
            type="button"
            variant="secondary"
            :text="syncingId === account.id ? 'Synchroniseren…' : 'Nu synchroniseren'"
            :disabled="syncingId === account.id"
            @click="onSyncNow(account)"
          />
          <nldd-button
            type="button"
            variant="critical-tinted"
            text="Loskoppelen"
            :disabled="deleteAccount.isPending.value"
            @click="openDisconnectDialog(account)"
          />
        </nldd-button-group>

        <!-- Inline edit-form for "Token vervangen" on this row. -->
        <form
          v-else
          :class="$style.form"
          @submit="handleSubmit"
        >
          <nldd-form-field label="Nieuw token">
            <nldd-password-field
              :value="token"
              placeholder="plak je nieuwe token hier"
              autocomplete="off"
              @input="(e: CustomEvent<{ value: string }>) => token = e.detail.value"
            />
          </nldd-form-field>

          <nldd-form-field label="Basis-URL (optioneel)">
            <nldd-text-field
              :value="baseUrl"
              placeholder="https://digilab.overheid.nl/chat"
              autocomplete="off"
              @input="(e: CustomEvent<{ value: string }>) => baseUrl = e.detail.value"
            />
          </nldd-form-field>

          <nldd-form-field label="Label (optioneel)">
            <nldd-text-field
              :value="label"
              placeholder="bijv. Werk of Digilab"
              autocomplete="off"
              @input="(e: CustomEvent<{ value: string }>) => label = e.detail.value"
            />
          </nldd-form-field>

          <div role="alert" :class="$style.alertRegion">
            <div v-if="errorMessage" :class="$style.error">
              <nldd-icon name="exclamation-triangle" size="16" aria-hidden="true" />
              <span>{{ errorMessage }}</span>
            </div>
          </div>

          <nldd-button-group orientation="horizontal">
            <nldd-button
              type="submit"
              variant="primary"
              :text="isPending ? 'Opslaan...' : 'Opslaan en testen'"
              :disabled="isPending"
              @click="handleSubmit"
            />
            <nldd-button
              type="button"
              variant="neutral-tinted"
              text="Annuleren"
              @click="closeForm"
            />
          </nldd-button-group>
        </form>
      </li>
    </ul>

    <nldd-button-group
      v-if="hasAccounts && !showCreateForm"
      orientation="horizontal"
    >
      <nldd-button
        type="button"
        variant="primary"
        text="Mattermost-server toevoegen"
        @click="openCreateForm"
      />
      <slot name="secondary-action" />
    </nldd-button-group>

    <form
      v-if="showCreateForm"
      :class="$style.form"
      @submit="handleSubmit"
    >
      <Hint
        :active="tokenHintActive"
        text="Plak hier je Mattermost-token"
        supporting-text="Nog geen token? Verderop staat stap-voor-stap uitleg om er een te maken."
        placement="bottom"
        @close="tokenHint.dismiss()"
      >
        <nldd-form-field label="Token">
          <nldd-password-field
            :value="token"
            placeholder="plak je token hier"
            autocomplete="off"
            @input="(e: CustomEvent<{ value: string }>) => token = e.detail.value"
          />
        </nldd-form-field>
      </Hint>

      <nldd-form-field label="Basis-URL (optioneel)">
        <nldd-text-field
          :value="baseUrl"
          placeholder="https://digilab.overheid.nl/chat"
          autocomplete="off"
          @input="(e: CustomEvent<{ value: string }>) => baseUrl = e.detail.value"
        />
      </nldd-form-field>

      <nldd-form-field label="Label (optioneel)">
        <nldd-text-field
          :value="label"
          placeholder="bijv. Werk of Digilab"
          autocomplete="off"
          @input="(e: CustomEvent<{ value: string }>) => label = e.detail.value"
        />
      </nldd-form-field>

      <!-- Always-in-DOM alert region. role=alert (implicitly assertive -
           no explicit aria-live, which would conflict) is present at
           hydration so screen readers register the live region up front;
           the error itself toggles via v-if inside the wrapper.
           WCAG 2.1 4.1.3. -->
      <div role="alert" :class="$style.alertRegion">
        <div v-if="errorMessage" :class="$style.error">
          <nldd-icon name="exclamation-triangle" size="16" aria-hidden="true" />
          <span>{{ errorMessage }}</span>
        </div>
      </div>

      <nldd-button-group orientation="horizontal">
        <nldd-button
          type="submit"
          variant="primary"
          :text="isPending ? 'Opslaan...' : 'Token opslaan en testen'"
          :disabled="!token || isPending"
          @click="handleSubmit"
        />
        <nldd-button
          v-if="hasAccounts"
          type="button"
          variant="neutral-tinted"
          text="Annuleren"
          @click="closeForm"
        />
        <slot name="secondary-action" />
      </nldd-button-group>
    </form>

    <nldd-modal-dialog
      ref="disconnectDialogRef"
      :class="$style.disconnectDialog"
      accessible-label="Mattermost-koppeling verwijderen?"
      @close="closeDisconnectDialog"
    >
      <div :class="$style.disconnectBody">
        <h2 :class="$style.disconnectTitle">Mattermost-koppeling verwijderen?</h2>
        <p :class="$style.disconnectText">
          Je verbreekt de koppeling met
          <strong>{{ disconnectTarget?.label }}</strong>. De opgeslagen
          berichten van deze server verdwijnen mee uit Waggle. Dit kun je
          niet ongedaan maken. Berichten van andere servers blijven staan.
          Je kunt deze server later opnieuw koppelen.
        </p>
      </div>

      <nldd-button
        slot="actions"
        variant="neutral-tinted"
        text="Annuleren"
        @click="closeDisconnectDialog"
      />
      <nldd-button
        slot="actions"
        variant="destructive"
        text="Verwijder koppeling"
        @click="confirmDisconnect"
      />
    </nldd-modal-dialog>

    <!-- Token help: collapsible explanation with steps. Chevron-expand
         pattern identical to the collapsible section headers. Default
         open when there is no server yet, closed once a server is added. -->
    <div :class="$style.help">
      <button
        type="button"
        :class="$style.helpSummary"
        :aria-expanded="helpOpen"
        aria-controls="mm-token-help"
        @click="toggleHelp"
      >
        <nldd-icon v-if="helpOpen" name="chevron-down-small" :class="$style.helpCaret" size="16" aria-hidden="true" />
        <nldd-icon v-else name="chevron-right-small" :class="$style.helpCaret" size="16" aria-hidden="true" />
        <span>Hoe kom ik aan een Mattermost-token?</span>
      </button>
      <div v-if="helpOpen" id="mm-token-help" :class="$style.helpBody">
        <p>
          Log eerst in op je Mattermost-omgeving in de browser.
          <template v-if="loginUrl">
            {{ ' ' }}
            <a :href="loginUrl" target="_blank" rel="noopener noreferrer">Openen</a>
          </template>
        </p>

        <h4 :class="$style.helpRoute">Route A - via je accountinstellingen</h4>
        <ol :class="$style.helpSteps">
          <li>Klik linksboven op je profielfoto en kies <strong>Profiel</strong>.</li>
          <li>
            Open het tabblad <strong>Security</strong>. In oudere
            Mattermost-versies heet dit <em>Account Settings &rarr; Security</em>.
          </li>
          <li>
            Scroll naar <strong>Persoonlijke toegangstokens</strong> en klik
            op <strong>Aanmaken</strong>.
          </li>
          <li>
            Geef het token een herkenbare naam, bijvoorbeeld
            <em> Waggle</em>, en als beschrijving
            <em> Waggle - persoonlijke saved-berichten</em>.
          </li>
          <li>
            Klik op <strong>Aanmaken</strong> en kopieer de getoonde
            <strong> Access Token</strong> (niet de Token-ID).
          </li>
          <li>Plak het token hierboven en klik op opslaan.</li>
        </ol>
        <p :class="$style.helpLink">
          Officiele documentatie:{{ ' ' }}
          <a
            href="https://docs.mattermost.com/security/personal-access-tokens.html"
            target="_blank"
            rel="noopener noreferrer"
          >
            Mattermost Personal Access Tokens
          </a>
        </p>
        <p :class="$style.helpNote">
          Niet elke Mattermost-instantie staat persoonlijke tokens toe. Zie
          je de optie niet? Gebruik dan route B.
        </p>

        <h4 :class="$style.helpRoute">Route B - via een browser-cookie</h4>
        <p>
          Werkt op Mattermost-omgevingen waar persoonlijke tokens
          uitgeschakeld zijn. Je gebruikt de sessie-cookie uit je ingelogde
          browser-tab als token.
        </p>
        <ol :class="$style.helpSteps">
          <li>
            Open in dezelfde browser-tab waarin je net bent ingelogd de
            developer tools via de <strong>F12</strong>-toets.
          </li>
          <li>
            Ga naar tabblad <strong>Application</strong> (Chrome/Edge) of
            <strong> Storage</strong> (Firefox) &rarr; <strong>Cookies</strong>
            &rarr; selecteer je Mattermost-domein.
          </li>
          <li>
            Zoek de cookie genaamd <code>MMAUTHTOKEN</code> en kopieer de
            waarde (<em>Value</em>).
          </li>
          <li>Plak die waarde in het Token-veld hierboven.</li>
        </ol>
        <p :class="$style.helpNote">
          Deze sessie-token verloopt vanzelf wanneer je in Mattermost
          uitlogt of je sessie afloopt. Dan moet je 'm opnieuw ophalen.
        </p>

        <p :class="$style.helpNote">
          Je token wordt versleuteld opgeslagen in Waggle.
        </p>
      </div>
    </div>
  </div>
</template>

<style module>

.root {
  display: flex;
  flex-direction: column;
  gap: var(--primitives-space-16);
}

.meta {
  color: var(--semantics-content-color);
  font-size: var(--primitives-font-size-80);
  margin: 0;
}

.serverList {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
}

/* Flat list rows separated by a hairline - no per-row card/box. */
.serverRow {
  display: flex;
  flex-direction: column;
  gap: var(--primitives-space-8);
  padding: var(--primitives-space-12) 0;
  border-bottom: 1px solid var(--semantics-dividers-color);
}

.serverRow:last-child {
  border-bottom: 0;
}

.serverLabel {
  font-weight: var(--primitives-font-weight-body-bold);
  color: var(--semantics-content-color);
}

.serverMeta {
  margin: 0;
  color: var(--semantics-content-secondary-color);
}

.warning {
  display: flex;
  align-items: center;
  gap: var(--primitives-space-8);
  padding: var(--primitives-space-8) var(--primitives-space-12);
  background: var(--color-warning-bg);
  color: var(--color-warning);
  border-radius: var(--primitives-corner-radius-sm);
}

.form {
  display: flex;
  flex-direction: column;
  gap: var(--primitives-space-12);
}

/* Empty alert region drops out of the flex flow so it doesn't add a gap
 * above the buttons when there is no error to show. */
.alertRegion:empty { display: none; }

.error {
  display: flex;
  align-items: center;
  gap: var(--primitives-space-8);
  padding: var(--primitives-space-8) var(--primitives-space-12);
  background: var(--color-danger-bg);
  color: var(--semantics-content-critical-color);
  border-radius: var(--primitives-corner-radius-sm);
}

.disconnectDialog {
  --semantics-overlays-corner-radius: var(--primitives-corner-radius-md);
}

.disconnectBody {
  display: flex;
  flex-direction: column;
  gap: var(--primitives-space-12);
  width: 100%;
  text-align: left;
}

.disconnectTitle {
  margin: 0;
  font-size: var(--primitives-font-size-200);
  font-weight: var(--primitives-font-weight-body-bold);
  color: var(--semantics-content-color);
  line-height: var(--primitives-line-height-tight);
}

.disconnectText {
  margin: 0;
  color: var(--semantics-content-color);
  line-height: var(--primitives-line-height-snug);
}

.help {
  margin-top: var(--primitives-space-8);
  background: var(--semantics-surfaces-tinted-background-color);
  border: 1px solid var(--semantics-dividers-color);
  border-radius: var(--primitives-corner-radius-sm);
  padding: var(--primitives-space-12) var(--primitives-space-16);
}

.helpSummary {
  display: inline-flex;
  align-items: center;
  gap: var(--primitives-space-8);
  cursor: pointer;
  font-weight: var(--primitives-font-weight-body-bold);
  color: var(--semantics-content-color);
  user-select: none;
  padding: var(--primitives-space-4) 0;
  background: transparent;
  border: 0;
  font-family: inherit;
  font-size: inherit;
  width: 100%;
  text-align: left;
}
.helpSummary:hover { color: var(--semantics-links-color); }

.helpCaret {
  flex-shrink: 0;
  color: var(--semantics-content-secondary-color);
}

.helpBody {
  margin-top: var(--primitives-space-12);
  color: var(--semantics-content-color);
  display: flex;
  flex-direction: column;
  gap: var(--primitives-space-12);
}

.helpRoute {
  margin: var(--primitives-space-8) 0 0 0;
  font-size: var(--primitives-font-size-80);
  font-weight: var(--primitives-font-weight-body-bold);
  color: var(--semantics-content-color);
  text-transform: uppercase;
  letter-spacing: 0.04em;
}

.helpSteps {
  margin: 0;
  padding-left: var(--primitives-space-20);
  display: flex;
  flex-direction: column;
  gap: var(--primitives-space-8);
}

.helpSteps li {
  line-height: var(--primitives-line-height-snug);
}

.helpNote {
  margin: 0;
  color: var(--semantics-content-secondary-color);
}

.helpLink {
  margin: 0;
}

.helpLink a {
  color: var(--semantics-links-color);
  text-decoration: underline;
}
</style>
