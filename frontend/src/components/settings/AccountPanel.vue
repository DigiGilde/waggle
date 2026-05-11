<script setup lang="ts">
import { computed, ref } from 'vue';

import { useDeleteAccount, usePutAccount } from '../../api/hooks';
import type { AccountStatus } from '../../types/api';

type NlddModalDialogElement = HTMLElement & {
  show(): void;
  hide(): void;
  updateComplete?: Promise<unknown>;
};

// Waggle is Mattermost-only. This panel only accepts `provider: 'mattermost'`.
const props = defineProps<{
  provider: 'mattermost';
  account: AccountStatus | undefined;
}>();

const emit = defineEmits<{
  connected: [];
}>();

function formatRelative(iso: string | null): string {
  if (!iso) return 'nooit';
  const then = new Date(iso).getTime();
  const diffMin = Math.round((Date.now() - then) / 60000);
  if (diffMin < 1) return 'zojuist';
  if (diffMin < 60) return `${diffMin}m geleden`;
  const hours = Math.round(diffMin / 60);
  if (hours < 24) return `${hours}u geleden`;
  const days = Math.round(hours / 24);
  return `${days}d geleden`;
}

const token = ref('');
const baseUrl = ref('');
const putAccount = usePutAccount();
const deleteAccount = useDeleteAccount();

// Collapsible help: same pattern as the sub-pile headers on the board -
// ChevronRight (closed) / ChevronDown (open). Default open until the
// account is connected, after which it closes to keep the settings page calm.
const helpOpen = ref(!props.account?.connected);

function toggleHelp() {
  helpOpen.value = !helpOpen.value;
}

// Derive login URL from the user-supplied base_url (without the /api/v4
// suffix). We only show a link if the user has entered something in the
// base_url field themselves.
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

const connected = computed(() => props.account?.connected ?? false);
const status = computed(() => props.account?.status ?? null);

const statusVariant = computed(() => {
  const s = status.value;
  if (s === 'ok') return 'success';
  if (s === 'expired') return 'critical';
  if (s === 'error') return 'warning';
  return 'neutral';
});

const statusLabel = computed(() => {
  const s = status.value;
  if (s === 'ok') return 'Gekoppeld';
  if (s === 'expired') return 'Verlopen';
  if (s === 'error') return 'Fout';
  return 'Niet gekoppeld';
});

function handleSave(e: Event) {
  e.preventDefault();
  if (!token.value) return;
  putAccount.mutate(
    {
      provider: props.provider,
      token: token.value,
      base_url: baseUrl.value || undefined,
    },
    {
      onSuccess: () => {
        token.value = '';
        baseUrl.value = '';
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

async function openDisconnectDialog() {
  const el = disconnectDialogRef.value;
  if (!el) return;
  if (el.updateComplete) await el.updateComplete;
  el.show();
}

function closeDisconnectDialog() {
  disconnectDialogRef.value?.hide();
}

function confirmDisconnect() {
  closeDisconnectDialog();
  deleteAccount.mutate(props.provider);
}

const errorMessage = computed(() => {
  if (!putAccount.isError.value) return null;
  const err = putAccount.error.value as { status?: number; message?: string } | null;
  if (err?.status === 422) return 'Token is ongeldig - controleer en probeer opnieuw';
  return 'Opslaan mislukt.';
});
</script>

<template>
  <div>
    <nldd-title size="5">
      <h3>Mattermost</h3>
      <p slot="subtitle" :class="$style.meta">
        <template v-if="connected">
          <template v-if="account?.username">
            <strong>{{ account.username }}</strong> &middot;
          </template>
          laatst geverifieerd {{ formatRelative(account?.last_verified_at ?? null) }}
        </template>
        <template v-else>
          Nog niet verbonden - voeg een token toe om te starten.
        </template>
      </p>
      <nldd-tag slot="actions" :variant="statusVariant" :text="statusLabel" />
    </nldd-title>

    <div v-if="account?.status_detail" :class="$style.detail">
      <nldd-icon name="exclamation-triangle" size="md" aria-hidden="true" />
      <span>{{ account.status_detail }}</span>
    </div>

    <form :class="$style.form" @submit="handleSave">
      <nldd-form-field label="Token">
        <nldd-password-field
          :value="token"
          :placeholder="connected ? 'Vervangen' : 'plak je token hier'"
          autocomplete="off"
          @input="(e: CustomEvent<{ value: string }>) => token = e.detail.value"
        />
      </nldd-form-field>

      <nldd-form-field label="Basis-URL (optioneel)">
        <nldd-text-field
          :value="baseUrl"
          placeholder="https://digilab.overheid.nl/chat/api/v4"
          autocomplete="off"
          @input="(e: CustomEvent<{ value: string }>) => baseUrl = e.detail.value"
        />
      </nldd-form-field>

      <!-- Always-in-DOM alert region. role=alert + aria-live=polite must be
           present at hydration so screen readers register the live region
           up front; the error itself toggles via v-if inside the wrapper.
           WCAG 2.1 4.1.3. -->
      <div role="alert" aria-live="polite" :class="$style.alertRegion">
        <div v-if="errorMessage" :class="$style.error">
          <nldd-icon name="exclamation-triangle" size="md" aria-hidden="true" />
          <span>{{ errorMessage }}</span>
        </div>
      </div>

      <nldd-button-group orientation="horizontal">
        <nldd-button
          type="submit"
          variant="primary"
          :text="putAccount.isPending.value ? 'Opslaan...' : connected ? 'Token vervangen en testen' : 'Token opslaan en testen'"
          :disabled="!token || putAccount.isPending.value"
          @click="handleSave"
        />
        <nldd-button
          v-if="connected"
          type="button"
          variant="critical-tinted"
          text="Loskoppelen"
          :disabled="deleteAccount.isPending.value"
          @click="openDisconnectDialog"
        />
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
          Je opgeslagen berichten en geplande berichten blijven staan, maar
          Waggle synchroniseert niet meer met Mattermost. Je kunt op elk
          moment opnieuw koppelen.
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
         pattern identical to the sub-pile headers on the board. Default
         open when there is no token yet, closed once Waggle is connected. -->
    <div :class="$style.help">
      <button
        type="button"
        :class="$style.helpSummary"
        :aria-expanded="helpOpen"
        aria-controls="mm-token-help"
        @click="toggleHelp"
      >
        <nldd-icon v-if="helpOpen" name="chevron-down-small" :class="$style.helpCaret" size="sm" aria-hidden="true" />
        <nldd-icon v-else name="chevron-right-small" :class="$style.helpCaret" size="sm" aria-hidden="true" />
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

.meta {
  color: var(--semantics-content-color);
  font-size: var(--text-base);
  margin: 0;
}

.detail {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-2) var(--space-3);
  background: var(--color-warning-bg);
  color: var(--color-warning);
  border-radius: var(--radius-md);
  font-size: var(--text-sm);
}

.form {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.field {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}

.label {
  font-size: var(--text-sm);
  font-weight: var(--font-weight-medium);
  color: var(--semantics-content-color);
}

/* Empty alert region drops out of the flex flow so it doesn't add a gap
 * above the buttons when there is no error to show. */
.alertRegion:empty { display: none; }

.error {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-2) var(--space-3);
  background: var(--color-danger-bg);
  color: var(--semantics-content-error-color);
  border-radius: var(--radius-md);
  font-size: var(--text-sm);
}

.disconnectDialog {
  --semantics-overlays-corner-radius: var(--primitives-corner-radius-md);
}

.disconnectBody {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  width: 100%;
  text-align: left;
}

.disconnectTitle {
  margin: 0;
  font-size: var(--text-xl);
  font-weight: var(--font-weight-semibold);
  color: var(--semantics-content-color);
  line-height: var(--line-height-tight);
}

.disconnectText {
  margin: 0;
  color: var(--semantics-content-color);
  line-height: var(--line-height-normal);
}

.help {
  margin-top: var(--space-2);
  background: var(--semantics-surfaces-tinted-background-color);
  border: 1px solid var(--semantics-dividers-color);
  border-radius: var(--radius-md);
  padding: var(--space-3) var(--space-4);
  font-size: var(--text-sm);
}

.helpSummary {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  cursor: pointer;
  font-weight: var(--font-weight-semibold);
  color: var(--semantics-content-color);
  user-select: none;
  padding: var(--space-1) 0;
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
  margin-top: var(--space-3);
  color: var(--semantics-content-color);
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.helpRoute {
  margin: var(--space-2) 0 0 0;
  font-size: var(--text-sm);
  font-weight: var(--font-weight-semibold);
  color: var(--semantics-content-color);
  text-transform: uppercase;
  letter-spacing: 0.04em;
}

.helpSteps {
  margin: 0;
  padding-left: var(--space-5);
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.helpSteps li {
  line-height: var(--line-height-normal);
}

.helpNote {
  margin: 0;
  color: var(--semantics-content-secondary-color);
  font-size: var(--text-sm);
}

.helpLink {
  margin: 0;
  font-size: var(--text-sm);
}

.helpLink a {
  color: var(--semantics-links-color);
  text-decoration: underline;
}
</style>
