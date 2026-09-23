<script setup lang="ts">
import { computed, ref } from 'vue';

import {
  useCreateAccount,
  useDeleteAccount,
  useMattermostAccounts,
  useTriggerAccountSync,
  useUpdateAccount,
} from '../../api/hooks';
import type { AccountStatusResponse } from '../../types/api';
import { accountErrorTarget } from '../../lib/accountErrors';
import Hint from '../hints/Hint.vue';
import ConfirmDialog from '../ConfirmDialog.vue';
import MattermostServerFields from './MattermostServerFields.vue';
import { useHint } from '../../composables/useHint';

// Waggle is Mattermost-only. This panel only accepts `provider: 'mattermost'`.
defineProps<{
  provider: 'mattermost';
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

function onSyncNow(account: AccountStatusResponse) {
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
function serverWarning(account: AccountStatusResponse): string | null {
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

function openEditForm(account: AccountStatusResponse) {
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
      },
    },
  );
}

// Disconnect-confirm modal. window.confirm() has inconsistent screen-reader
// behaviour (NVDA resets focus, VoiceOver sometimes only reads "alert"),
// can't be styled, and ignores prefers-reduced-motion. WCAG 2.1 4.1.2.
const disconnectTarget = ref<AccountStatusResponse | null>(null);

function openDisconnectDialog(account: AccountStatusResponse) {
  disconnectTarget.value = account;
}

function closeDisconnectDialog() {
  disconnectTarget.value = null;
}

function confirmDisconnect() {
  const target = disconnectTarget.value;
  closeDisconnectDialog();
  if (!target) return;
  deleteAccount.mutate(target.id);
}

// Gated on isError, never on the error's shape: an error carrying no status
// still has to land somewhere the user can see it.
const saveError = computed(() => {
  if (editingAccountId.value && updateAccount.isError.value) {
    return accountErrorTarget(updateAccount.error.value);
  }
  if (!editingAccountId.value && createAccount.isError.value) {
    return accountErrorTarget(createAccount.error.value);
  }
  return null;
});

const errorField = computed(() => saveError.value?.field ?? null);
// `undefined` rather than `false`: on an element that has not upgraded yet Vue
// writes the attribute, and form-field reads it with hasAttribute(), for which
// the string "false" is true.
const tokenInvalid = computed(() => errorField.value === 'token' || undefined);
const fieldErrorMessage = computed(() =>
  saveError.value?.field ? saveError.value.message : null,
);
const bannerMessage = computed(() =>
  saveError.value && saveError.value.field === null ? saveError.value.message : null,
);
</script>

<template>
  <nldd-container
    layout="stack"
    gap="16"
  >
    <nldd-title :size="5">
      <h3>Mattermost-servers</h3>
    </nldd-title>
    <!-- Not slot="subtitle": nldd-title hard-codes that slot to the secondary
         colour with !important, and this is an instruction, not a label. -->
    <p :class="$style.lead">
      <template v-if="hasAccounts">
        Verbind een of meer Mattermost-servers om saved-berichten op te halen.
      </template>
      <template v-else>
        Nog niet verbonden - voeg een token toe om te starten.
      </template>
    </p>

    <p
      v-if="isLoading"
      :class="$style.meta"
    >Laden...</p>

    <ul
      v-else-if="hasAccounts"
      :class="$style.serverList"
    >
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

        <div
          v-if="serverWarning(account)"
          :class="$style.warning"
          role="status"
        >
          <nldd-icon
            name="exclamation-triangle"
            size="16"
            aria-hidden="true"
          />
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
              :invalid="tokenInvalid"
              :unmet="tokenInvalid && 'edit-token-error'"
              placeholder="plak je nieuwe token hier"
              autocomplete="off"
              @input="(e: CustomEvent<{ value: string }>) => token = e.detail.value"
            />
            <nldd-validation-list>
              <nldd-validation-item id="edit-token-error">
                {{ errorField === 'token' ? fieldErrorMessage : '' }}
              </nldd-validation-item>
            </nldd-validation-list>
          </nldd-form-field>

          <MattermostServerFields
            id-prefix="edit"
            :base-url="baseUrl"
            :label="label"
            :error-field="errorField"
            :error-message="fieldErrorMessage"
            @update:base-url="baseUrl = $event"
            @update:label="label = $event"
          />

          <nldd-banner
            v-if="bannerMessage"
            variant="critical"
            :text="bannerMessage"
          />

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
            :invalid="tokenInvalid"
            :unmet="tokenInvalid && 'new-token-error'"
            placeholder="plak je token hier"
            autocomplete="off"
            @input="(e: CustomEvent<{ value: string }>) => token = e.detail.value"
          />
          <nldd-validation-list>
            <nldd-validation-item id="new-token-error">
              {{ errorField === 'token' ? fieldErrorMessage : '' }}
            </nldd-validation-item>
          </nldd-validation-list>
        </nldd-form-field>
      </Hint>

      <MattermostServerFields
        id-prefix="new"
        :base-url="baseUrl"
        :label="label"
        :error-field="errorField"
        :error-message="fieldErrorMessage"
        @update:base-url="baseUrl = $event"
        @update:label="label = $event"
      />

      <nldd-banner
        v-if="bannerMessage"
        variant="critical"
        :text="bannerMessage"
      />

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
      </nldd-button-group>
    </form>

    <ConfirmDialog
      v-if="disconnectTarget"
      accessible-label="Mattermost-koppeling verwijderen?"
      @close="closeDisconnectDialog"
    >
      <nldd-title :size="5">
        <h2>Mattermost-koppeling verwijderen?</h2>
      </nldd-title>
      <p :class="$style.disconnectText">
        Je verbreekt de koppeling met
        <strong>{{ disconnectTarget.label }}</strong>. De opgeslagen
        berichten van deze server verdwijnen mee uit Waggle, net als je
        ingeplande berichten en concepten voor deze server (inclusief
        bijlagen). Dit kun je niet ongedaan maken. Berichten van andere
        servers blijven staan. Je kunt deze server later opnieuw koppelen.
      </p>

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
    </ConfirmDialog>

    <!-- Token help: collapsible explanation with steps. Chevron-expand
         pattern identical to the collapsible section headers. Default
         open when there is no server yet, closed once a server is added. -->
    <!-- nldd-box draws the surface and nothing else since 0.8.80; the
         inset is the container's. Without it the caret sits inside the
         corner radius. -->
    <nldd-box>
      <nldd-container padding="16">
        <button
          type="button"
          :class="$style.helpSummary"
          :aria-expanded="helpOpen"
          aria-controls="mm-token-help"
          @click="toggleHelp"
        >
          <nldd-icon
            v-if="helpOpen"
            name="chevron-down-small"
            :class="$style.helpCaret"
            size="16"
            aria-hidden="true"
          />
          <nldd-icon
            v-else
            name="chevron-right-small"
            :class="$style.helpCaret"
            size="16"
            aria-hidden="true"
          />
          <span>Hoe kom ik aan een Mattermost-token?</span>
        </button>
        <nldd-container
          v-if="helpOpen"
          id="mm-token-help"
          layout="stack"
          gap="12"
          :class="$style.helpBody"
        >
          <p>
            Log eerst in op je Mattermost-omgeving in de browser.
            <template v-if="loginUrl">
              {{ ' ' }}
              <a
                :href="loginUrl"
                target="_blank"
                rel="noopener noreferrer"
              >Openen</a>
            </template>
          </p>

          <nldd-title
            :size="5"
            :class="$style.helpRoute"
          >
            <h4>Route A - via je accountinstellingen</h4>
          </nldd-title>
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

          <nldd-title
            :size="5"
            :class="$style.helpRoute"
          >
            <h4>Route B - via een browser-cookie</h4>
          </nldd-title>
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
        </nldd-container>
      </nldd-container>
    </nldd-box>
  </nldd-container>
</template>

<style module>


.lead {
  margin: 0;
}

/* "Laden..." - a status that labels the list below it, not a sentence. */
.meta {
  color: var(--semantics-content-secondary-color);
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
  gap: var(--semantics-forms-fields-gap);
}

/* Empty alert region drops out of the flex flow so it doesn't add a gap
 * above the buttons when there is no error to show. */


.disconnectText {
  margin: 0;
  color: var(--semantics-content-color);
  line-height: var(--primitives-line-height-snug);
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
}


/* The container gap is uniform, but a heading needs more room before it than
 * after. This is the one place a margin is right rather than double spacing. */
.helpRoute {
  margin-top: var(--primitives-space-16);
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
}

.helpLink {
  margin: 0;
}

.helpLink a {
  color: var(--semantics-links-color);
  text-decoration: underline;
}
</style>
