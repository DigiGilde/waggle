<script setup lang="ts">
import { ref, toRef, watch } from 'vue';

import type { Settings } from '../../types/api';
import { useDelayedFlag } from '../../composables/useDelayedFlag';
import { setShortcutsEnabled } from '../../lib/shortcuts';
import { useTheme } from '../../stores/theme';
import SaveStatus from './SaveStatus.vue';

const props = defineProps<{
  value: Settings;
  onChange: (patch: Partial<Settings>) => void;
  onRetry: () => void;
  pending: boolean;
  paused: boolean;
  failed: boolean;
}>();

const { setTheme } = useTheme();

// Most saves finish in a blink; announcing those only flashes.
const showSaving = useDelayedFlag(toRef(props, 'pending'));

// Which field the running save belongs to, so the notice can sit beside it.
type FieldKey = 'sync' | 'theme' | 'links' | 'shortcuts' | 'teamGroups' | 'spellcheck';
const savingField = ref<FieldKey | null>(null);

function busyOn(field: FieldKey) {
  return showSaving.value && savingField.value === field;
}
function pausedOn(field: FieldKey) {
  return props.paused && savingField.value === field;
}

// saveTheme/saveShortcutsEnabled apply before the PUT resolves. props.value only
// advances on a successful PUT, so it still holds the server-side value after a failure.
watch(() => props.failed, (failed) => {
  if (failed) {
    setTheme(props.value.theme);
    setShortcutsEnabled(props.value.shortcuts_enabled);
  }
});

const INTERVAL_OPTIONS = [
  { value: '60', label: '1 minuut' },
  { value: '300', label: '5 minuten' },
  { value: '3600', label: '1 uur' },
];

function readEventValue(e: Event): string {
  // nldd-radio-button-group fires change with detail: { checked, value }; the
  // target fallback keeps a plain input working.
  const ce = e as CustomEvent<{ value: string }>;
  return ce.detail?.value ?? (e.target as HTMLSelectElement | HTMLInputElement | null)?.value ?? '';
}

function saveInterval(e: Event) {
  savingField.value = 'sync';
  props.onChange({ sync_interval_seconds: Number(readEventValue(e)) });
}

function saveTheme(e: Event) {
  const val = readEventValue(e) as Settings['theme'];
  savingField.value = 'theme';
  props.onChange({ theme: val });
  setTheme(val);
}

function saveOpenLinksInDesktopApp(e: Event) {
  // nldd-radio-button-group fires change with detail: { checked, value }
  const val = readEventValue(e);
  savingField.value = 'links';
  props.onChange({ open_links_in_desktop_app: val === 'app' });
}

function saveShortcutsEnabled(e: Event) {
  const ce = e as CustomEvent<{ checked: boolean }>;
  const checked = ce.detail?.checked ?? (e.target as HTMLInputElement | null)?.checked ?? true;
  savingField.value = 'shortcuts';
  props.onChange({ shortcuts_enabled: checked });
  setShortcutsEnabled(checked);
}

function saveGroupUnreadByTeam(e: Event) {
  const ce = e as CustomEvent<{ checked: boolean }>;
  const checked = ce.detail?.checked ?? (e.target as HTMLInputElement | null)?.checked ?? false;
  savingField.value = 'teamGroups';
  props.onChange({ group_unread_by_team: checked });
}

function saveSpellcheckEnabled(e: Event) {
  const ce = e as CustomEvent<{ checked: boolean }>;
  const checked = ce.detail?.checked ?? (e.target as HTMLInputElement | null)?.checked ?? true;
  savingField.value = 'spellcheck';
  props.onChange({ spellcheck_enabled: checked });
}
</script>

<template>
  <div>
    <!-- These groups need no explicit accessible name: nldd-form-field labels
         the slotted element itself, and that element already carries
         role="radiogroup". -->
    <div :class="$style.fields">
      <!--
        :key forceert remount wanneer de waarde van buiten verandert (bv.
        na een import-replace). Zonder :key blijft NLDD's interne shadow-
        DOM-state op de oude waarde staan.
      -->
      <nldd-form-field label="Sync-interval">
        <nldd-radio-button-group
          :key="`sync-${value.sync_interval_seconds}`"
          name="sync-interval"
          @change="saveInterval"
        >
          <nldd-radio-button-field
            v-for="o in INTERVAL_OPTIONS"
            :key="o.value"
            :value="o.value"
            :label="o.label"
            :checked="String(value.sync_interval_seconds) === o.value"
          />
        </nldd-radio-button-group>
        <SaveStatus
          :busy="busyOn('sync')"
          :paused="pausedOn('sync')"
        />
      </nldd-form-field>

      <nldd-form-field label="Thema">
        <nldd-radio-button-group
          :key="`theme-${value.theme}`"
          name="theme"
          @change="saveTheme"
        >
          <nldd-radio-button-field
            value="system"
            label="Systeem"
            :checked="value.theme === 'system'"
          />
          <nldd-radio-button-field
            value="light"
            label="Licht"
            :checked="value.theme === 'light'"
          />
          <nldd-radio-button-field
            value="dark"
            label="Donker"
            :checked="value.theme === 'dark'"
          />
        </nldd-radio-button-group>
        <SaveStatus
          :busy="busyOn('theme')"
          :paused="pausedOn('theme')"
        />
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
      <SaveStatus
        :busy="busyOn('links')"
        :paused="pausedOn('links')"
      />
      <nldd-form-field-help-text>Bij "desktop-app" openen team-, kanaal- en bericht-links direct in de Mattermost-app. Dit vereist een geinstalleerde desktop-app. Zonder app kunnen links niet worden geopend.</nldd-form-field-help-text>
    </nldd-form-field>

    <!-- No label on the form-field: nldd-checkbox-field renders its own. -->
    <nldd-form-field>
      <nldd-checkbox-field
        :key="`shortcuts-${value.shortcuts_enabled}`"
        label="Sneltoetsen met lettertoetsen"
        :checked="value.shortcuts_enabled || undefined"
        @change="saveShortcutsEnabled"
      />
      <SaveStatus
        :busy="busyOn('shortcuts')"
        :paused="pausedOn('shortcuts')"
      />
      <nldd-form-field-help-text>Losse letters zoals j, k en g-combinaties. Pijltjes, Tab, Enter en Esc werken altijd. Het overzicht staat onder Sneltoetsen in het menu.</nldd-form-field-help-text>
    </nldd-form-field>

    <nldd-form-field>
      <nldd-checkbox-field
        :key="`team-groups-${value.group_unread_by_team}`"
        label="Groepeer Postvak en Meelezen per team"
        :checked="value.group_unread_by_team || undefined"
        @change="saveGroupUnreadByTeam"
      />
      <SaveStatus
        :busy="busyOn('teamGroups')"
        :paused="pausedOn('teamGroups')"
      />
      <nldd-form-field-help-text>Elk team krijgt een eigen kopje. Directe en groepsberichten staan samen onderaan.</nldd-form-field-help-text>
    </nldd-form-field>

    <nldd-form-field>
      <nldd-checkbox-field
        :key="`spellcheck-${value.spellcheck_enabled}`"
        label="Spellingscontrole bij typen"
        :checked="value.spellcheck_enabled || undefined"
        @change="saveSpellcheckEnabled"
      />
      <SaveStatus
        :busy="busyOn('spellcheck')"
        :paused="pausedOn('spellcheck')"
      />
      <nldd-form-field-help-text>In reacties, nieuwe berichten en notities. De controle zelf doet je browser, met de talen die je daar hebt ingesteld. Sommige browsers bieden een uitgebreide variant die je tekst naar de leverancier stuurt; die zet je in de browser aan of uit.</nldd-form-field-help-text>
    </nldd-form-field>

    <!-- The button is the point: this panel saves on change, so re-picking the
         same value fires nothing and there is otherwise no way to try again. -->
    <nldd-banner
      v-if="failed"
      variant="critical"
      text="Opslaan mislukt"
    >
      <nldd-button
        slot="actions"
        appearance="secondary"
        text="Opnieuw proberen"
        :disabled="pending"
        @click="onRetry"
      />
    </nldd-banner>
  </div>
</template>

<style module>
.fields {
  display: grid;
  grid-template-columns: 1fr 1fr;
  /* Without this the shorter group stretches to match the taller one and
     leaves dead space below its last option. */
  align-items: start;
  gap: var(--primitives-space-20);
}

@media (max-width: 640px) {
  .fields {
    grid-template-columns: 1fr;
  }
}
</style>
