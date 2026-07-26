<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import { useQueryClient } from '@tanstack/vue-query';

import { ApiError, importData, type ImportResponse } from '../../api/me';
import { qk } from '../../api/hooks';

// Map of internal setting keys to user-facing Dutch labels.
const SETTING_LABELS: Record<string, string> = {
  sync_interval_seconds: 'Sync-interval',
  theme: 'Thema',
  open_links_in_desktop_app: 'Open links in desktop-app',
};

function settingLabel(key: string): string {
  return SETTING_LABELS[key] ?? key;
}

function humanizeValue(key: string, value: unknown): string {
  if (key === 'sync_interval_seconds' && typeof value === 'number') {
    const min = Math.round(value / 60);
    return `${min} ${min === 1 ? 'minuut' : 'minuten'}`;
  }
  if (key === 'theme' && typeof value === 'string') {
    const themeMap: Record<string, string> = {
      system: 'Systeem',
      light: 'Licht',
      dark: 'Donker',
    };
    return themeMap[value] ?? value;
  }
  if (typeof value === 'boolean') {
    return value ? 'Aan' : 'Uit';
  }
  return String(value);
}

const qc = useQueryClient();

interface Props {
  mode: 'settings' | 'onboarding';
  onSuccess?: (result: ImportResponse) => void;
}

const props = defineProps<Props>();

type WizardStep = 'select' | 'preview' | 'done';
type ImportMode = 'merge' | 'replace';

const REPLACE_CONFIRM_TEXT = 'VERVANG ALLES';

const step = ref<WizardStep>('select');
const bundle = ref<Record<string, unknown> | null>(null);
const importMode = ref<ImportMode>('merge');
const recoveryKey = ref('');
const showRecoveryKeyField = ref(false);
const pending = ref(false);
const error = ref<string | null>(null);
const diff = ref<ImportResponse | null>(null);
const applySettings = ref<string[]>([]);
const replaceConfirm = ref('');
const result = ref<ImportResponse | null>(null);

const recoveryKeyInputRef = ref<HTMLInputElement | null>(null);
const fileInputRef = ref<HTMLInputElement | null>(null);
const fileName = ref<string | null>(null);
const isDragging = ref(false);

// In onboarding mode, always merge.
const effectiveMode = computed(
  () => props.mode === 'onboarding' ? 'merge' : importMode.value,
);

// The chosen file failed to parse - distinct from a valid (encrypted) bundle
// that still has `bundle` set while awaiting a recovery key.
const fileInvalid = computed(() => !!fileName.value && !bundle.value && !!error.value);

// Only highlight for an actual file drag, not text/link drags.
function onDragOver(e: DragEvent) {
  if (e.dataTransfer?.types?.includes('Files')) isDragging.value = true;
}

function onInputChange(e: Event) {
  const f = (e.target as HTMLInputElement).files?.[0];
  if (f) handleFile(f);
}

function onDrop(e: DragEvent) {
  isDragging.value = false;
  const f = e.dataTransfer?.files?.[0];
  if (f) handleFile(f);
}

// Reject the chosen file: show an error and drop the bundle so the zone reads
// as invalid. Clears the input so re-picking the same (corrected) file re-fires.
function rejectFile(message: string) {
  error.value = message;
  bundle.value = null;
  if (fileInputRef.value) fileInputRef.value.value = '';
}

async function handleFile(f: File) {
  fileName.value = f.name;
  error.value = null;
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(await f.text()) as Record<string, unknown>;
  } catch {
    rejectFile('Het bestand is geen geldige JSON.');
    return;
  }
  // Light sniff: a Waggle export always carries a top-level format_version. The
  // server (Pydantic) stays the authority on the full schema and exact version.
  if (typeof parsed.format_version !== 'number') {
    rejectFile('Dit lijkt geen Waggle-export.');
    return;
  }
  bundle.value = parsed;
  const isEncrypted = parsed.encrypted === true;
  showRecoveryKeyField.value = isEncrypted;
  if (isEncrypted) {
    await nextTick();
    recoveryKeyInputRef.value?.focus();
  }
}

// A file dropped outside the zone would otherwise make the browser navigate to
// it and tear down the app; swallow off-target file drops while mounted.
function preventStrayFileDrop(e: DragEvent) {
  if (e.dataTransfer?.types?.includes('Files')) e.preventDefault();
}
onMounted(() => {
  window.addEventListener('dragover', preventStrayFileDrop);
  window.addEventListener('drop', preventStrayFileDrop);
});
onBeforeUnmount(() => {
  window.removeEventListener('dragover', preventStrayFileDrop);
  window.removeEventListener('drop', preventStrayFileDrop);
});

async function onNextFromSelect() {
  if (!bundle.value || pending.value) return;
  pending.value = true;
  error.value = null;
  try {
    const res = await importData({
      dryRun: true,
      mode: effectiveMode.value,
      bundle: bundle.value,
      recovery_key: showRecoveryKeyField.value ? recoveryKey.value : undefined,
    });
    diff.value = res;
    step.value = 'preview';
  } catch (e) {
    if (e instanceof ApiError) {
      error.value = e.problem?.detail ?? e.problem?.title ?? e.message;
      const problemType = e.problem?.type ?? '';
      if (problemType.endsWith('/decryption-failed') || problemType.endsWith('/recovery-key-required')) {
        await nextTick();
        recoveryKeyInputRef.value?.focus();
      }
    } else {
      error.value = 'Voorvertonen mislukt';
    }
  } finally {
    pending.value = false;
  }
}

async function onImport() {
  if (!bundle.value || pending.value) return;
  if (effectiveMode.value === 'replace' && replaceConfirm.value !== REPLACE_CONFIRM_TEXT) return;
  pending.value = true;
  error.value = null;
  try {
    const importResult = await importData({
      dryRun: false,
      mode: effectiveMode.value,
      bundle: bundle.value,
      recovery_key: showRecoveryKeyField.value ? recoveryKey.value : undefined,
      apply_settings: applySettings.value,
    });
    // Bust caches so the rest of the app picks up the imported state.
    await Promise.all([
      qc.invalidateQueries({ queryKey: qk.cards }),
      qc.invalidateQueries({ queryKey: qk.readingList }),
      qc.invalidateQueries({ queryKey: qk.settings }),
      qc.invalidateQueries({ queryKey: qk.accounts }),
      qc.invalidateQueries({ queryKey: ['outgoing'] }),
    ]);
    props.onSuccess?.(importResult);
    result.value = importResult;
    step.value = 'done';
  } catch (e) {
    const msg = e instanceof ApiError ? (e.problem?.detail ?? e.message) : 'Import mislukt';
    error.value = msg;
  } finally {
    pending.value = false;
  }
}

function resetWizard() {
  step.value = 'select';
  bundle.value = null;
  diff.value = null;
  result.value = null;
  applySettings.value = [];
  replaceConfirm.value = '';
  recoveryKey.value = '';
  showRecoveryKeyField.value = false;
  error.value = null;
  fileName.value = null;
  isDragging.value = false;
  // Clear the native input so re-selecting the same file fires `change` again.
  if (fileInputRef.value) fileInputRef.value.value = '';
}

const stepNumber = computed(() => (step.value === 'select' ? 1 : 2));
const totalSteps = 2;

// Computed helpers for preview step
const previewDrafts = computed(() => diff.value?.drafts ?? { added: 0, skipped_existing: 0, schedule_expired: 0 });
const previewScheduled = computed(() => diff.value?.scheduled ?? { added: 0, skipped_existing: 0, schedule_expired: 0 });
const hasDraftsChanges = computed(() => previewDrafts.value.added > 0 || previewDrafts.value.skipped_existing > 0);
const hasScheduledChanges = computed(
  () => previewScheduled.value.added > 0 || previewScheduled.value.skipped_existing > 0 || previewScheduled.value.schedule_expired > 0,
);
const isEmpty = computed(() => {
  if (!diff.value) return true;
  return (
    diff.value.cards.added === 0 &&
    diff.value.cards.skipped_existing === 0 &&
    !hasDraftsChanges.value &&
    !hasScheduledChanges.value &&
    diff.value.settings_diff.length === 0
  );
});

function toggleApplySetting(key: string, checked: boolean) {
  if (checked) {
    applySettings.value = [...applySettings.value, key];
  } else {
    applySettings.value = applySettings.value.filter((k) => k !== key);
  }
}

// Done step helpers
const doneDrafts = computed(() => result.value?.drafts ?? { added: 0, skipped_existing: 0, schedule_expired: 0 });
const doneScheduled = computed(() => result.value?.scheduled ?? { added: 0, skipped_existing: 0, schedule_expired: 0 });
</script>

<template>
  <div :class="$style.panel">
    <!-- Overlay mode: the indicator wraps the wizard, dims it behind a frosted
         backdrop and makes it inert while loading. Toggled via `complete`. -->
    <nldd-activity-indicator
      :complete="!pending"
      show-text
      :text="step === 'select' ? 'Controleren...' : 'Importeren...'"
    >
      <!-- Restores the vertical rhythm the page gap-rule can't reach here. -->
      <div :class="$style.stack">
        <nldd-title :size="5">
          <h3>Importeren</h3>
        </nldd-title>
        <p :class="$style.stepIndicator">
          Stap {{ stepNumber }} van {{ totalSteps }}
        </p>

        <!-- Step 1: Select -->
        <template v-if="step === 'select'">
          <label
            :class="[$style.dropZone, { [$style.dragActive]: isDragging, [$style.dropError]: fileInvalid }]"
            data-testid="import-dropzone"
            @dragenter.prevent="onDragOver"
            @dragover.prevent="onDragOver"
            @dragleave.prevent="isDragging = false"
            @drop.prevent="onDrop"
          >
            <input
              id="import-file-input"
              ref="fileInputRef"
              type="file"
              accept="application/json,.json"
              class="visually-hidden"
              aria-label="Bestand selecteren"
              aria-describedby="import-file-prompt import-file-hint"
              :disabled="pending"
              @change="onInputChange"
            >
            <nldd-icon
              :name="fileName ? 'file-text' : 'cloud-arrow-up'"
              size="32"
              aria-hidden="true"
              :class="$style.dropIcon"
            />
            <span v-if="fileName" :class="$style.dropFilename">{{ fileName }}</span>
            <span v-else id="import-file-prompt" :class="$style.dropPrompt">
              Sleep een bestand hierheen of <span :class="$style.dropBrowse">klik om een bestand te zoeken</span>
            </span>
            <span id="import-file-hint" :class="$style.dropHint">
              {{ fileName ? 'Sleep of klik om een ander bestand te kiezen' : 'JSON-export van Waggle' }}
            </span>
          </label>
          <div role="status" aria-live="polite" class="visually-hidden">
            {{ fileName ? `Bestand geselecteerd: ${fileName}` : '' }}
          </div>

          <p
            v-if="error"
            :class="$style.error"
            role="alert"
          >
            {{ error }}
          </p>

          <template v-if="showRecoveryKeyField">
            <label for="import-recovery-key">Herstelcode</label>
            <!-- Niet :disabled tijdens pending: de error-handler focust dit veld
             terwijl pending nog true is; een disabled veld is niet focusbaar. -->
            <input
              id="import-recovery-key"
              ref="recoveryKeyInputRef"
              type="password"
              :value="recoveryKey"
              class="font-mono"
              @input="(e: Event) => recoveryKey = (e.target as HTMLInputElement).value"
            >
          </template>

          <nldd-form-field
            v-if="mode === 'settings'"
            label="Wat moet er gebeuren?"
          >
            <nldd-radio-button-group
              name="import-mode"
              :disabled="pending"
              @change="(e: Event) => { const v = (e as CustomEvent<{ value: string }>).detail?.value; if (v === 'merge' || v === 'replace') importMode = v; }"
            >
              <nldd-radio-button-field
                value="merge"
                label="Samenvoegen. Voegt nieuwe kaarten toe, behoudt bestaande"
                :checked="importMode === 'merge'"
              />
              <nldd-radio-button-field
                value="replace"
                label="Vervang alles. Verwijdert alle huidige data eerst"
                :checked="importMode === 'replace'"
              />
            </nldd-radio-button-group>
          </nldd-form-field>

          <nldd-button-group orientation="horizontal">
            <nldd-button
              variant="primary"
              text="Start import"
              :loading="pending"
              :disabled="!bundle"
              @click="onNextFromSelect"
            />
          </nldd-button-group>
        </template>

        <!-- Step 2: Preview -->
        <template v-if="step === 'preview' && diff">
          <div
            role="status"
            aria-live="polite"
            class="visually-hidden"
          >
            Voorvertoning geladen
          </div>

          <div
            v-if="diff.replaced_existing"
            role="alert"
            :class="$style.warning"
          >
            <nldd-icon
              name="exclamation-triangle"
              size="20"
              aria-hidden="true"
            />
            <span>
              Let op: je huidige {{ diff.replaced_existing.cards }} items inclusief
              {{ diff.replaced_existing.drafts ?? 0 }} concept berichten,
              {{ diff.replaced_existing.scheduled ?? 0 }} geplande berichten en
              {{ diff.replaced_existing.notes ?? 0 }} notities worden verwijderd als je deze import uitvoert. Dit kan
              niet ongedaan gemaakt worden.
            </span>
          </div>

          <p v-if="isEmpty">
            De bundel bevat geen wijzigingen ten opzichte van je huidige werkruimte.
          </p>
          <template v-else>
            <h4 :class="$style.summaryHeading">
              Wat we gaan doen
            </h4>
            <ul :class="$style.summary">
              <li>
                {{ diff.cards.added }} kaarten worden toegevoegd
                <template v-if="diff.cards.skipped_existing > 0">
                  , {{ diff.cards.skipped_existing }} bestaan al en worden overgeslagen
                </template>
              </li>
              <li v-if="hasDraftsChanges">
                {{ previewDrafts.added }} concept berichten worden toegevoegd
                <template v-if="previewDrafts.skipped_existing > 0">
                  , {{ previewDrafts.skipped_existing }} bestaan al en worden overgeslagen
                </template>
              </li>
              <li v-if="hasScheduledChanges">
                {{ previewScheduled.added }} geplande berichten worden toegevoegd
                <template v-if="previewScheduled.skipped_existing > 0">
                  , {{ previewScheduled.skipped_existing }} bestaan al en worden overgeslagen
                </template>
                <template v-if="previewScheduled.schedule_expired > 0">
                  , waarvan {{ previewScheduled.schedule_expired }} verlopen en als verzendprobleem gemarkeerd worden
                </template>
              </li>
            </ul>
          </template>

          <div v-if="diff.settings_diff.length > 0">
            <p>Voorkeuren in de bundel verschillen van je huidige:</p>
            <table :class="$style.diffTable">
              <thead>
                <tr>
                  <th scope="col">
                    <span class="visually-hidden">Toepassen</span>
                  </th>
                  <th scope="col">
                    Instelling
                  </th>
                  <th scope="col">
                    Huidig
                  </th>
                  <th scope="col">
                    In bundel
                  </th>
                </tr>
              </thead>
              <tbody>
                <tr
                  v-for="entry in diff.settings_diff"
                  :key="entry.key"
                >
                  <td>
                    <input
                      :id="`apply-${entry.key}`"
                      type="checkbox"
                      :aria-label="`Toepassen: ${entry.key}`"
                      :checked="applySettings.includes(entry.key)"
                      :disabled="pending"
                      @change="(e: Event) => toggleApplySetting(entry.key, (e.target as HTMLInputElement).checked)"
                    >
                  </td>
                  <td>
                    <label :for="`apply-${entry.key}`">{{ settingLabel(entry.key) }}</label>
                  </td>
                  <td>{{ humanizeValue(entry.key, entry.current) }}</td>
                  <td>{{ humanizeValue(entry.key, entry.in_bundle) }}</td>
                </tr>
              </tbody>
            </table>
          </div>

          <template v-if="effectiveMode === 'replace' && !isEmpty">
            <p>
              Typ <strong>{{ REPLACE_CONFIRM_TEXT }}</strong> om te bevestigen.
            </p>
            <nldd-text-field
              id="replace-confirm-input"
              :accessible-label="`Typ ${REPLACE_CONFIRM_TEXT} om te bevestigen`"
              autocapitalize="characters"
              autocomplete="off"
              :value="replaceConfirm"
              :disabled="pending"
              @input="(e: CustomEvent<{ value: string }>) => replaceConfirm = e.detail?.value ?? (e.target as HTMLInputElement).value"
            />
          </template>

          <p
            v-if="error"
            :class="$style.error"
            role="alert"
          >
            {{ error }}
          </p>

          <nldd-button-group orientation="horizontal">
            <nldd-button
              variant="neutral-base"
              text="Terug"
              @click="() => step = 'select'"
            />
            <nldd-button
              v-if="!isEmpty"
              :variant="effectiveMode === 'replace' ? 'destructive' : 'primary'"
              text="Importeer"
              :loading="pending"
              :disabled="effectiveMode === 'replace' && replaceConfirm !== REPLACE_CONFIRM_TEXT"
              @click="onImport"
            />
          </nldd-button-group>
        </template>

        <!-- Step 3: Done -->
        <template v-if="step === 'done' && result">
          <div
            role="status"
            aria-live="polite"
            :class="$style.successBanner"
          >
            Import voltooid
          </div>
          <h4 :class="$style.summaryHeading">
            Wat we hebben gedaan
          </h4>
          <ul :class="$style.summary">
            <li>{{ result.cards.added }} kaarten toegevoegd</li>
            <li>{{ doneDrafts.added }} concept berichten toegevoegd</li>
            <li>
              {{ doneScheduled.added }} geplande berichten toegevoegd
              <template v-if="doneScheduled.schedule_expired > 0">
                , waarvan {{ doneScheduled.schedule_expired }} verlopen en als verzendprobleem gemarkeerd
              </template>
            </li>
            <li v-if="result.settings_applied.length > 0">
              {{ result.settings_applied.length }} voorkeuren bijgewerkt
            </li>
          </ul>
          <nldd-button-group orientation="horizontal">
            <nldd-button
              variant="primary"
              text="Sluiten"
              @click="resetWizard"
            />
          </nldd-button-group>
        </template>
      </div>
    </nldd-activity-indicator>
  </div>
</template>

<style module>
.panel {
  position: relative;
}

.stack {
  display: flex;
  flex-direction: column;
  gap: var(--primitives-space-16);
}

.stepIndicator {
  font-size: var(--primitives-font-size-80);
  color: var(--semantics-content-secondary-color);
  margin: 0;
}

.dropZone {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--primitives-space-8);
  padding: var(--primitives-space-20) var(--primitives-space-16);
  border: 2px dashed var(--semantics-dividers-color);
  border-radius: var(--primitives-corner-radius-sm);
  background: var(--semantics-surfaces-base-background-color);
  text-align: center;
  cursor: pointer;
  transition:
    border-color var(--primitives-transition-duration-fast) var(--primitives-transition-easing-default),
    background-color var(--primitives-transition-duration-fast) var(--primitives-transition-easing-default);
}

.dropZone:hover {
  border-color: var(--semantics-links-color);
}

.dropZone:focus-within {
  outline: var(--semantics-focus-ring-outline);
  outline-offset: var(--semantics-focus-ring-outline-offset);
  box-shadow: var(--semantics-focus-ring-box-shadow);
}

.dragActive {
  border-style: solid;
  border-color: var(--semantics-links-color);
  background: var(--semantics-surfaces-tinted-background-color);
}

/* `.dropZone.dropError` (not just `.dropError`) so the critical border wins over
 * `.dropZone:hover`, which is otherwise more specific. */
.dropZone.dropError {
  border-color: var(--semantics-content-critical-color);
}

.dropError .dropIcon {
  color: var(--semantics-content-critical-color);
}

/* Inner content must not capture drag events, otherwise dragleave fires as the
 * pointer crosses a child and the highlight flickers. */
.dropZone > * {
  pointer-events: none;
}

.dropIcon {
  color: var(--semantics-links-color);
}

.dropPrompt,
.dropFilename {
  color: var(--semantics-content-color);
}

.dropFilename {
  font-weight: var(--primitives-font-weight-body-bold);
  word-break: break-all;
}

.dropBrowse {
  color: var(--semantics-links-color);
  text-decoration: underline;
}

.dropHint {
  font-size: var(--primitives-font-size-80);
  color: var(--semantics-content-secondary-color);
}

.fieldset {
  border: 1px solid var(--semantics-dividers-color);
  border-radius: var(--primitives-corner-radius-sm);
  padding: var(--primitives-space-8) var(--primitives-space-12);
  display: flex;
  flex-direction: column;
  gap: var(--primitives-space-4);
}

.summaryHeading {
  font-weight: var(--primitives-font-weight-body-bold);
  margin: 0;
}

.summary {
  margin: 0;
  padding-left: var(--primitives-space-20);
  display: flex;
  flex-direction: column;
  gap: var(--primitives-space-8);
}

.successBanner {
  padding: var(--primitives-space-8) var(--primitives-space-12);
  background: var(--color-success-bg);
  color: var(--color-success);
  border-radius: var(--primitives-corner-radius-sm);
  font-weight: var(--primitives-font-weight-body-bold);
}

.legend {
  padding: 0 var(--primitives-space-4);
  font-weight: var(--primitives-font-weight-body-bold);
}

.radioLabel {
  display: flex;
  align-items: center;
  gap: var(--primitives-space-8);
  cursor: pointer;
}

.diffTable {
  width: 100%;
  border-collapse: collapse;
}

.diffTable th,
.diffTable td {
  text-align: left;
  padding: var(--primitives-space-4) var(--primitives-space-8);
  border-bottom: 1px solid var(--semantics-dividers-color);
}

.warning {
  background: var(--color-danger-bg);
  border-left: 3px solid var(--semantics-content-critical-color);
  padding: var(--primitives-space-8) var(--primitives-space-12);
  border-radius: var(--primitives-corner-radius-sm);
  display: flex;
  align-items: flex-start;
  gap: var(--primitives-space-8);
}

.error {
  padding: var(--primitives-space-8) var(--primitives-space-12);
  background: var(--color-danger-bg);
  color: var(--semantics-content-critical-color);
  border-radius: var(--primitives-corner-radius-sm);
}
</style>
