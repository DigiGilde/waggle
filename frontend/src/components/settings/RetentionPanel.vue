<script setup lang="ts">
import type { RetentionDays, Settings } from '../../types/api';

const props = defineProps<{
  value: Settings;
  onChange: (patch: Partial<Settings>) => void;
  pending: boolean;
}>();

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
  props.onChange({ retention_finished_posts_days: toDays(readEventValue(e)) });
}

function saveCards(e: Event) {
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
          data-test="retention-posts"
          :key="`posts-${selectValue(value.retention_finished_posts_days)}`"
          @change="savePosts"
        >
          <select
            :value="selectValue(value.retention_finished_posts_days)"
            aria-label="Bewaartermijn uitgaande post"
          >
            <option v-for="o in OPTIONS" :key="o.value" :value="o.value">{{ o.label }}</option>
          </select>
        </nldd-dropdown>
      </nldd-form-field>

      <nldd-form-field
        label="Voltooide en gelezen kaarten, behalve die met een notitie"
      >
        <nldd-dropdown
          data-test="retention-cards"
          :key="`cards-${selectValue(value.retention_completed_cards_days)}`"
          @change="saveCards"
        >
          <select
            :value="selectValue(value.retention_completed_cards_days)"
            aria-label="Bewaartermijn voltooide en gelezen kaarten"
          >
            <option v-for="o in OPTIONS" :key="o.value" :value="o.value">{{ o.label }}</option>
          </select>
        </nldd-dropdown>
      </nldd-form-field>
    </div>

    <p v-if="pending" :class="$style.hint">Opslaan...</p>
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

.hint {
  margin: 0;
  font-size: var(--primitives-font-size-80);
  color: var(--semantics-content-secondary-color);
}
</style>
