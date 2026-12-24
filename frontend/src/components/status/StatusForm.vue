<!-- The fields of a status, on the Status page itself and in its dialog. The buttons are the parent's. -->
<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue';

import { useCreateStatus, useUpdateStatus } from '../../api/statuses';
import { isCustomEmojiName, mattermostEmojiName } from '../../lib/emojiLookup';
import {
  fromPeriodFields,
  type PeriodFields,
  periodPresets,
  toDateField,
  toPeriodFields,
} from '../../lib/statusTime';
import type { AccountStatusResponse } from '../../types/api';
import EmojiPicker from '../composer/EmojiPicker.vue';
import { NO_EMOJI, type StatusDraft, usableAccounts } from './statusDraft';
import StatusEmoji from './StatusEmoji.vue';

const TEXT_MAX = 100;
const MIN_LENGTH_MS = 60_000;

const props = defineProps<{
  draft: StatusDraft;
  accounts: AccountStatusResponse[];
  /** Was just saved: Enter may not send it again. */
  locked?: boolean;
}>();
const emit = defineEmits<{ saved: [] }>();

const create = useCreateStatus();
const update = useUpdateStatus();
const busy = computed(() => create.isPending.value || update.isPending.value);

const emoji = ref(
  props.draft.emoji === NO_EMOJI && props.draft.text.trim() ? '' : props.draft.emoji,
);
const text = ref(props.draft.text);

const choices = computed(() => (props.draft.accountId ? [] : usableAccounts(props.accounts)));
const chosen = ref(new Set(choices.value.map((a) => a.id)));
/** A server can go while the form is open. A single one has no checkbox. */
const accountIds = computed(() => {
  if (props.draft.accountId) return [props.draft.accountId];
  const ids = choices.value.map((a) => a.id);
  return ids.length === 1 ? ids : ids.filter((id) => chosen.value.has(id));
});
/** A server's own emoji mean nothing on another one. */
const singleAccount = computed(() => (accountIds.value.length === 1 ? accountIds.value[0] : null));

// NLDD's checkbox fires `change` twice, so set the state rather than flip it.
function onAccountChange(id: string, e: Event): void {
  const next = new Set(chosen.value);
  if ((e as CustomEvent<{ checked: boolean }>).detail.checked) next.add(id);
  else next.delete(id);
  chosen.value = next;
  if (!singleAccount.value && isCustomEmojiName(emoji.value)) emoji.value = '';
}

const pickerId = useId();
const picker = ref<(HTMLElement & { hide(): void }) | null>(null);
/** The picker takes the focus when it mounts, so it waits for the popover. */
const pickerOpen = ref(false);

/** A press elsewhere closes the popover by itself, on the emoji button too. */
function onPickerClose(): void {
  if (window.event?.type !== 'mousedown') picker.value?.hide();
}

function pickEmoji(picked: { name: string; unicode: string | null }): void {
  emoji.value = mattermostEmojiName(picked);
  picker.value?.hide();
}

/** Mattermost has no status without an emoji: it makes that a speech balloon. */
const shownEmoji = computed(() => emoji.value || NO_EMOJI);
const emojiLabel = computed(() => `Emoji kiezen, nu ${shownEmoji.value.replaceAll('_', ' ')}`);

function useDefaultEmoji(): void {
  emoji.value = NO_EMOJI;
  picker.value?.hide();
}

const opened = toPeriodFields(props.draft.beginFixed ? null : props.draft.startsAt, props.draft.endsAt);
const period = ref(opened);
const withTimes = ref(opened.startTime !== '' || opened.endTime !== '');
const today = toDateField(new Date());
const noEnd = ref(props.draft.noEnd);

/** The end that was filled in stays, unless the begin has moved past it. */
function setNoEnd(on: boolean): void {
  noEnd.value = on;
  if (!on && period.value.endDate < period.value.startDate) pick({ endDate: '' });
}

/** The end of a status that begins now, or runs already. */
type EndChoice = 'none' | 'today' | 'tomorrow' | 'date';
const END_CHOICES: { value: EndChoice; label: string }[] = [
  { value: 'none', label: 'Geen' },
  { value: 'today', label: 'Vandaag' },
  { value: 'tomorrow', label: 'Morgen' },
  { value: 'date', label: 'Datum' },
];

function openedEnd(): EndChoice {
  if (props.draft.noEnd) return 'none';
  const [day, next] = periodPresets().map((p) => p.endDate);
  return ({ [day]: 'today', [next]: 'tomorrow' } as const)[opened.endDate] ?? 'date';
}
const endChoice = ref<EndChoice>(openedEnd());
const open = computed(() => (props.draft.beginFixed ? endChoice.value === 'none' : noEnd.value));

/** Worked out when asked: the form can be open past midnight. */
function endDate(): string {
  if (open.value) return '';
  const [day, next] = periodPresets().map((p) => p.endDate);
  if (props.draft.beginFixed && endChoice.value === 'today') return day;
  if (props.draft.beginFixed && endChoice.value === 'tomorrow') return next;
  return period.value.endDate;
}

function onRange(e: Event): void {
  const [startDate = '', endDate = ''] = (e as CustomEvent<{ value: string }>).detail.value.split('/');
  period.value = { ...period.value, startDate, endDate };
}

/** NLDD's fields keep text they could not read until their value changes. */
const fieldsKey = ref(0);

function pick(change: Partial<PeriodFields>): void {
  period.value = { ...period.value, ...change };
  fieldsKey.value += 1;
}

/** "Vandaag" is no choice for a status that begins later. */
const beginsLater = props.draft.startsAt !== null;
const presets = () => periodPresets().slice(beginsLater ? 1 : 0);
const PRESETS = presets().map((p) => p.label);

function pickPreset(index: number): void {
  const picked = presets()[index];
  noEnd.value = false;
  pick({ startDate: picked.startDate, endDate: picked.endDate });
}

/** The calendar tells about a first day only here. Without this, closing it on
 * one day would leave the status starting now. What is typed is taken along at
 * once: on blur, the form would move from under the click that caused it. */
function onRangeInput(e: Event): void {
  const { start, end } = (e as CustomEvent<{ start?: string; end?: string }>).detail;
  if (typeof start === 'string') period.value = { ...period.value, startDate: start, endDate: end ?? '' };
  else onRange(e);
}

function setPeriod(field: keyof PeriodFields, e: Event): void {
  period.value = { ...period.value, [field]: (e as CustomEvent<{ value: string }>).detail.value };
}

const moments = () =>
  fromPeriodFields({
    ...period.value,
    endDate: endDate(),
    ...(withTimes.value || props.draft.beginFixed ? {} : { startTime: '', endTime: '' }),
  });

interface Problem {
  text: string;
  field?: 'date' | 'startTime' | 'endTime';
}
const error = ref<Problem | null>(null);
/** Something was filled in. */
const started = ref(false);
watch([emoji, text, period, noEnd, endChoice, withTimes, chosen], () => {
  error.value = null;
  started.value = true;
});

const dateField = ref<HTMLElement | null>(null);
const startTimeField = ref<HTMLElement | null>(null);
const endTimeField = ref<HTMLElement | null>(null);

/** Text that is no date reads as an empty field, which means something else here. */
function refused(field: HTMLElement | null): boolean {
  return (field as HTMLInputElement | null)?.validity?.valid === false;
}

function problem(startsAt: string | null, endsAt: string | null): Problem | null {
  if (accountIds.value.length === 0) return { text: 'Kies minstens één server.' };
  if (!emoji.value && !text.value.trim()) return { text: 'Kies een emoji of schrijf een tekst.' };
  if (refused(dateField.value)) {
    return { text: 'Controleer de datum: dd-mm-jjjj, vanaf vandaag.', field: 'date' };
  }
  if (refused(startTimeField.value)) {
    return { text: 'Controleer de begintijd, bijvoorbeeld 17:00.', field: 'startTime' };
  }
  if (refused(endTimeField.value)) {
    return { text: 'Controleer de eindtijd, bijvoorbeeld 17:00.', field: 'endTime' };
  }
  if (!open.value && !endDate()) {
    const none = props.draft.beginFixed ? 'Geen' : 'Geen einde';
    return { text: `Kies een einddatum, of kies "${none}".`, field: 'date' };
  }
  const from = Math.max(startsAt ? Date.parse(startsAt) : 0, Date.now());
  if (endsAt && Date.parse(endsAt) < from + MIN_LENGTH_MS) {
    return { text: 'Kies een einde dat na het begin en na nu ligt.', field: 'date' };
  }
  return null;
}

/** A new banner per attempt, so a screen reader reads the same message again. */
const attempt = ref(0);

async function save(): Promise<void> {
  if (busy.value || props.locked) return;
  attempt.value += 1;
  const chosenPeriod = moments();
  const startsAt = props.draft.beginFixed ? props.draft.startsAt : chosenPeriod.startsAt;
  error.value = problem(startsAt, chosenPeriod.endsAt);
  if (error.value) return;
  const body = {
    emoji: emoji.value || NO_EMOJI,
    text: text.value,
    starts_at: startsAt,
    ends_at: chosenPeriod.endsAt,
  };
  try {
    if (props.draft.id) await update.mutateAsync({ id: props.draft.id, body });
    else await create.mutateAsync({ ...body, account_ids: accountIds.value });
    emit('saved');
  } catch (e) {
    error.value = { text: (e as Error).message };
  }
}

const saveText = computed(() => (!props.draft.beginFixed && moments().startsAt ? 'Plannen' : 'Instellen'));

defineExpose({ save, saveText, busy, started });
</script>

<template>
  <nldd-container
    layout="stack"
    gap="16"
  >
    <nldd-form-field
      group
      label="Emoji en tekst"
    >
      <nldd-container
        layout="row"
        gap="8"
        vertical-alignment="center"
      >
        <nldd-tooltip
          text="Emoji kiezen"
          :timing="pickerOpen ? 'never' : 'delay'"
        >
          <nldd-icon-button
            appearance="neutral-tinted"
            :accessible-label="emojiLabel"
            tooltip-timing="never"
            popup-type="dialog"
            :popovertarget="pickerId"
          >
            <StatusEmoji
              slot="icon"
              :name="shownEmoji"
              :account-id="singleAccount"
            />
          </nldd-icon-button>
        </nldd-tooltip>
        <nldd-text-field
          accessible-label="Tekst"
          :value="text"
          :maxlength="TEXT_MAX"
          placeholder="Bijvoorbeeld: Met vakantie"
          autocomplete="off"
          @input="(e: CustomEvent<{ value: string }>) => (text = e.detail.value)"
          @keydown.enter="save"
        />
      </nldd-container>
    </nldd-form-field>
    <nldd-popover
      :id="pickerId"
      ref="picker"
      accessible-label="Emoji kiezen"
      @open="pickerOpen = true"
      @close="pickerOpen = false"
    >
      <template v-if="pickerOpen">
        <EmojiPicker
          embedded
          :account-id="singleAccount"
          @select="pickEmoji"
          @close="onPickerClose"
        />
        <nldd-button
          v-if="shownEmoji !== NO_EMOJI"
          appearance="neutral-transparent"
          text="Standaardemoji gebruiken"
          @click="useDefaultEmoji"
        />
      </template>
    </nldd-popover>
    <nldd-form-field
      v-if="choices.length > 1"
      group
      label="Server"
    >
      <nldd-checkbox-field
        v-for="a in choices"
        :key="a.id"
        :label="a.label"
        :checked="chosen.has(a.id)"
        @change="onAccountChange(a.id, $event)"
      />
    </nldd-form-field>
    <template v-if="draft.beginFixed">
      <nldd-form-field label="Einde">
        <nldd-segmented-control
          width="fit-content"
          :value="endChoice"
          @change="(e: CustomEvent<{ value: string }>) => (endChoice = e.detail.value as EndChoice)"
        >
          <nldd-segmented-control-item
            v-for="o in END_CHOICES"
            :key="o.value"
            :value="o.value"
            :text="o.label"
          />
        </nldd-segmented-control>
      </nldd-form-field>
      <nldd-form-field
        v-if="endChoice === 'date'"
        label="Tot en met"
      >
        <nldd-date-field
          ref="dateField"
          :value="period.endDate"
          :min="today"
          :invalid="error?.field === 'date' || undefined"
          @input="setPeriod('endDate', $event)"
          @change="setPeriod('endDate', $event)"
        />
      </nldd-form-field>
    </template>
    <template v-else>
      <nldd-form-field :label="noEnd ? 'Vanaf' : 'Periode'">
        <nldd-date-field
          v-if="noEnd"
          :key="`start-${fieldsKey}`"
          ref="dateField"
          :value="period.startDate"
          :min="today"
          :invalid="error?.field === 'date' || undefined"
          @input="setPeriod('startDate', $event)"
          @change="setPeriod('startDate', $event)"
        />
        <nldd-date-field
          v-else
          :key="`range-${fieldsKey}`"
          ref="dateField"
          range
          width="full"
          :value="`${period.startDate}/${period.endDate}`"
          :min="today"
          :invalid="error?.field === 'date' || undefined"
          @input="onRangeInput"
          @change="onRange"
        />
      </nldd-form-field>
      <nldd-container
        layout="wrap"
        gap="8"
        role="group"
        aria-label="Snel een periode kiezen"
      >
        <nldd-button
          v-for="(label, i) in PRESETS"
          :key="label"
          appearance="neutral-tinted"
          size="sm"
          :text="label"
          @click="pickPreset(i)"
        />
      </nldd-container>
      <nldd-container layout="stack">
        <nldd-checkbox-field
          label="Geen einde"
          :checked="noEnd"
          @change="(e: CustomEvent<{ checked: boolean }>) => setNoEnd(e.detail.checked)"
        />
        <nldd-checkbox-field
          label="Ook een tijd kiezen"
          :checked="withTimes"
          @change="(e: CustomEvent<{ checked: boolean }>) => (withTimes = e.detail.checked)"
        />
      </nldd-container>
    </template>
    <nldd-form-field-row v-if="draft.beginFixed ? !open : withTimes">
      <nldd-form-field
        v-if="!draft.beginFixed"
        label="Begintijd"
        optional
      >
        <nldd-time-field
          :key="fieldsKey"
          ref="startTimeField"
          :value="period.startTime"
          :invalid="error?.field === 'startTime' || undefined"
          @input="setPeriod('startTime', $event)"
          @change="setPeriod('startTime', $event)"
        />
      </nldd-form-field>
      <nldd-form-field
        v-if="!open"
        label="Eindtijd"
        optional
      >
        <nldd-time-field
          :key="fieldsKey"
          ref="endTimeField"
          :value="period.endTime"
          :invalid="error?.field === 'endTime' || undefined"
          @input="setPeriod('endTime', $event)"
          @change="setPeriod('endTime', $event)"
        />
      </nldd-form-field>
    </nldd-form-field-row>
    <nldd-banner
      v-if="error"
      :key="attempt"
      role="alert"
      variant="critical"
      size="sm"
      :text="error.text"
    />
  </nldd-container>
</template>
