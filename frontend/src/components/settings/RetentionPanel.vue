<script setup lang="ts">
import { ref, toRef } from 'vue';

import type { RetentionDays, Settings } from '../../types/api';
import { useDelayedFlag } from '../../composables/useDelayedFlag';
import SaveStatus from './SaveStatus.vue';

const props = defineProps<{
  value: Settings;
  onChange: (patch: Partial<Settings>) => void;
  onRetry: () => void;
  pending: boolean;
  paused: boolean;
  failed: boolean;
}>();

// Most saves finish in a blink; announcing those only flashes.
const showSaving = useDelayedFlag(toRef(props, 'pending'));

// Which field the running save belongs to, so the notice can sit beside it.
type FieldKey = 'posts' | 'cards';
const savingField = ref<FieldKey | null>(null);

function busyOn(field: FieldKey) {
  return showSaving.value && savingField.value === field;
}
function pausedOn(field: FieldKey) {
  return props.paused && savingField.value === field;
}

const OPTIONS: Array<{ label: string; value: string }> = [
  { label: 'Niet opruimen', value: 'uit' },
  { label: 'Na 30 dagen', value: '30' },
  { label: 'Na 90 dagen', value: '90' },
  { label: 'Na 180 dagen', value: '180' },
  { label: 'Na een jaar', value: '365' },
];

function readEventValue(e: Event): string {
  const ce = e as CustomEvent<{ value: string }>;
  return ce.detail?.value ?? (e.target as HTMLSelectElement | null)?.value ?? '';
}

function toDays(raw: string): RetentionDays | null {
  return raw === 'uit' ? null : (Number(raw) as RetentionDays);
}

function selectValue(days: RetentionDays | null): string {
  return days === null ? 'uit' : String(days);
}

function savePosts(e: Event) {
  savingField.value = 'posts';
  props.onChange({ retention_finished_posts_days: toDays(readEventValue(e)) });
}

function saveCards(e: Event) {
  savingField.value = 'cards';
  props.onChange({ retention_completed_cards_days: toDays(readEventValue(e)) });
}
</script>

<template>
  <div>
    <p :class="$style.intro">
      Hier stel je in of en wanneer Waggle afgehandelde berichten en voltooide kaarten opruimt.
      Concepten en kaarten met een notitie blijven altijd staan, wat je hier ook kiest.
      Opruimen haalt alleen de kopie in Waggle weg, je Mattermost-berichten blijven staan.
      Alleen een bericht dat je nooit hebt verstuurd ben je daarna echt kwijt.
    </p>

    <div :class="$style.fields">
      <nldd-form-field
        label="Verstuurde, geannuleerde en mislukte berichten uit je uitgaande post"
      >
        <!--
          :key forces a remount when the value changes from outside this
          dropdown. Without it, NLDD's internal shadow-DOM state stays on the
          old value.
        -->
        <nldd-dropdown
          :key="`posts-${selectValue(value.retention_finished_posts_days)}`"
          data-test="retention-posts"
          @change="savePosts"
        >
          <select :value="selectValue(value.retention_finished_posts_days)">
            <option
              v-for="o in OPTIONS"
              :key="o.value"
              :value="o.value"
            >{{ o.label }}</option>
          </select>
        </nldd-dropdown>
        <SaveStatus
          :busy="busyOn('posts')"
          :paused="pausedOn('posts')"
        />
      </nldd-form-field>

      <nldd-form-field
        label="Voltooide en gelezen kaarten, behalve die met een notitie"
      >
        <nldd-dropdown
          :key="`cards-${selectValue(value.retention_completed_cards_days)}`"
          data-test="retention-cards"
          @change="saveCards"
        >
          <select :value="selectValue(value.retention_completed_cards_days)">
            <option
              v-for="o in OPTIONS"
              :key="o.value"
              :value="o.value"
            >{{ o.label }}</option>
          </select>
        </nldd-dropdown>
        <SaveStatus
          :busy="busyOn('cards')"
          :paused="pausedOn('cards')"
        />
      </nldd-form-field>
    </div>

    <!-- This panel saves on change, so re-picking the same value fires nothing
         and there is otherwise no way to try again. -->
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
.intro {
  margin: 0;
  color: var(--semantics-content-color);
}

.fields {
  display: flex;
  flex-direction: column;
  gap: var(--primitives-space-16);
}

/* No colour or size rule: this is a sentence the user reads, so it takes the
   content tier, which is the default. It only appears when a save is slow or
   waiting, so it should not whisper. */
.hint {
  margin: 0;
}

/* Stays mounted so the live region exists before its text, but leaves the flex
   flow while empty - a zero-height flex child still consumes the gap. */
.hint:empty {
  position: absolute;
}
</style>
