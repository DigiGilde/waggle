<script setup lang="ts">
import { watch } from 'vue';

import type { Settings } from '../../types/api';
import { useTheme } from '../../stores/theme';

const props = defineProps<{
  value: Settings;
  onChange: (patch: Partial<Settings>) => void;
  pending: boolean;
  failed: boolean;
}>();

const { setTheme } = useTheme();

// saveTheme applies the theme before the PUT resolves. props.value only advances
// on a successful PUT, so it still holds the server-side theme after a failure.
watch(() => props.failed, (failed) => {
  if (failed) setTheme(props.value.theme);
});

const INTERVAL_OPTIONS: Array<{ label: string; value: string }> = [
  { label: '1 minuut', value: '60' },
  { label: '5 minuten', value: '300' },
  { label: '10 minuten', value: '600' },
  { label: '30 minuten', value: '1800' },
  { label: '1 uur', value: '3600' },
];

function readEventValue(e: Event): string {
  // nldd-dropdown re-dispatches change with detail.value; native select uses target.value
  const ce = e as CustomEvent<{ value: string }>;
  return ce.detail?.value ?? (e.target as HTMLSelectElement | HTMLInputElement | null)?.value ?? '';
}

function saveInterval(e: Event) {
  props.onChange({ sync_interval_seconds: Number(readEventValue(e)) });
}

function saveTheme(e: Event) {
  const val = readEventValue(e) as Settings['theme'];
  props.onChange({ theme: val });
  setTheme(val);
}

function saveOpenLinksInDesktopApp(e: Event) {
  // nldd-radio-button-group fires change with detail: { checked, value }
  const val = readEventValue(e);
  props.onChange({ open_links_in_desktop_app: val === 'app' });
}
</script>

<template>
  <div>
    <!-- aria-label on each <select> is load-bearing: nldd-form-field's <label>
         lives in its shadow DOM and cannot name the select across that boundary.
         nldd-dropdown only DEV-warns when it is missing. -->
    <div :class="$style.fields">
      <!--
        :key forceert remount wanneer de waarde van buiten verandert (bv.
        na een import-replace). Zonder :key blijft NLDD's interne shadow-
        DOM-state op de oude waarde staan.
      -->
      <nldd-form-field label="Sync-interval">
        <nldd-dropdown
          :key="`sync-${value.sync_interval_seconds}`"
          @change="saveInterval"
        >
          <select
            :value="String(value.sync_interval_seconds)"
            aria-label="Sync-interval"
          >
            <option
              v-for="o in INTERVAL_OPTIONS"
              :key="o.value"
              :value="o.value"
            >
              {{ o.label }}
            </option>
          </select>
        </nldd-dropdown>
      </nldd-form-field>

      <nldd-form-field label="Thema">
        <nldd-dropdown
          :key="`theme-${value.theme}`"
          @change="saveTheme"
        >
          <select
            :value="value.theme"
            aria-label="Thema"
          >
            <option value="system">
              Systeem
            </option>
            <option value="light">
              Licht
            </option>
            <option value="dark">
              Donker
            </option>
          </select>
        </nldd-dropdown>
      </nldd-form-field>
    </div>

    <nldd-form-field label="Mattermost-links openen in">
      <nldd-radio-button-group
        :key="`open-links-${value.open_links_in_desktop_app}`"
        name="open-links-in-desktop-app"
        @change="saveOpenLinksInDesktopApp"
      >
        <nldd-radio-button-field
          value="browser"
          label="Browser"
          :checked="!value.open_links_in_desktop_app"
        />
        <nldd-radio-button-field
          value="app"
          label="Desktop-app"
          :checked="value.open_links_in_desktop_app"
        />
      </nldd-radio-button-group>
      <nldd-form-field-help-text>Bij "desktop-app" openen team-, kanaal- en bericht-links direct in de Mattermost-app. Dit vereist een geinstalleerde desktop-app. Zonder app kunnen links niet worden geopend.</nldd-form-field-help-text>
    </nldd-form-field>

    <div
      role="status"
      :class="$style.status"
    >
      <span v-if="pending">Opslaan...</span>
    </div>
    <nldd-banner
      v-if="failed"
      variant="critical"
      text="Opslaan mislukt. Probeer het opnieuw."
    />
  </div>
</template>

<style module>
.fields {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: var(--primitives-space-20);
}

@media (max-width: 640px) {
  .fields {
    grid-template-columns: 1fr;
  }
}

.status {
  color: var(--semantics-content-secondary-color);
  font-size: var(--primitives-font-size-80);
}

/* Stays mounted so the live region is in the accessibility tree before its text
 * arrives, but leaves the flex flow while empty. A zero-height flex child still
 * consumes the container's gap, which is 16px of dead space under the last
 * field. display:none would drop it from the tree and defeat the point. */
.status:empty {
  position: absolute;
}
</style>
