<script setup lang="ts">
import { ref } from 'vue';
import { exportData, ApiError } from '../../api/me';
import RecoveryKeyModal from './RecoveryKeyModal.vue';

const encrypt = ref(false);
const pending = ref(false);
const error = ref<string | null>(null);

// When an encrypted export succeeds we keep the bundle + filename here
// so the download is only triggered after the user confirms in the modal.
const pendingDownload = ref<{
  bundle: unknown;
  filename: string;
  recoveryKey: string;
} | null>(null);

function triggerDownload(bundle: unknown, filename: string) {
  const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

async function onExport() {
  if (pending.value) return;
  pending.value = true;
  error.value = null;
  try {
    const result = await exportData({ encrypt: encrypt.value });
    if (result.recovery_key) {
      pendingDownload.value = {
        bundle: result.bundle,
        filename: result.filename,
        recoveryKey: result.recovery_key,
      };
    } else {
      triggerDownload(result.bundle, result.filename);
    }
  } catch (e) {
    const msg =
      e instanceof ApiError
        ? (e.problem?.detail ?? e.problem?.title ?? e.message)
        : 'Export mislukt';
    error.value = msg;
  } finally {
    pending.value = false;
  }
}

function onConfirmModalDownload() {
  if (!pendingDownload.value) return;
  triggerDownload(pendingDownload.value.bundle, pendingDownload.value.filename);
  pendingDownload.value = null;
}
</script>

<template>
  <div :class="$style.panel">
    <!-- Overlay mode: the indicator wraps the content, dims it behind a frosted
         backdrop and makes it inert while loading. Toggled via `complete`. -->
    <nldd-activity-indicator
      :complete="!pending"
      show-text
      text="Exporteren..."
    >
      <!-- The page's `.body nldd-card > *` gap rule only reaches .panel; this
           wrapper restores the vertical rhythm for the content one level down. -->
      <nldd-container
        layout="stack"
        gap="16"
      >
        <nldd-title size="display-5">
          <h3>Exporteren</h3>
        </nldd-title>
        <p :class="$style.body">
          Download een bestand met al je kaarten, notities en voorkeuren.
          Je Mattermost-token komt niet in de export, andere instellingen wel.
        </p>

        <!-- No label on the form-field: nldd-checkbox-field renders its own. -->
        <nldd-form-field>
          <nldd-checkbox-field
            label="Versleutel met herstelcode"
            :checked="encrypt"
            @change="(e: Event) => encrypt = (e as CustomEvent<{ checked: boolean }>).detail?.checked ?? (e.target as HTMLInputElement).checked"
          />
          <nldd-form-field-help-text>
            Het bestand wordt versleuteld met een eenmalig getoonde herstelcode. Zonder die code kun je het bestand later niet meer importeren.
          </nldd-form-field-help-text>
        </nldd-form-field>

        <nldd-button-group orientation="horizontal">
          <nldd-button
            appearance="primary"
            text="Genereer & download"
            :loading="pending"
            @click="onExport"
          />
        </nldd-button-group>

        <nldd-banner
          v-if="error"
          variant="critical"
          :text="error"
        />
      </nldd-container>
    </nldd-activity-indicator>

    <RecoveryKeyModal
      v-if="pendingDownload"
      :recovery-key="pendingDownload.recoveryKey"
      :on-confirm-download="onConfirmModalDownload"
      :on-cancel="() => pendingDownload = null"
    />
  </div>
</template>

<style module>
.panel {
  position: relative;
}

.body {
  margin: 0;
}

</style>
