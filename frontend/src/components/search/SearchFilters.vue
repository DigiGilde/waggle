<!--
  The search filters in a sheet. It edits a copy: only "Toepassen" hands the
  filters over, closing any other way drops the copy.
-->
<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, useId, watch } from 'vue';

import { useAllTargets, type AccountTarget } from '../../api/mmCompose';
import { isPersonQuery, useSearchPeople } from '../../api/searchPeople';
import { useScrollLock } from '../../composables/useScrollLock';
import { CHANNEL_KIND_ICON, channelKindIcon } from '../../lib/cardIcons';
import { channelMeta } from '../../lib/channelLabel';
import {
  EMPTY_FILTERS,
  MAX_FILTER_PICKS,
  PERIOD_PRESETS,
  type PeriodPreset,
  type SearchFilterChannel,
  type SearchFilterPerson,
  type SearchFilters,
} from '../../lib/searchFilters';
import { matchesTokens, queryTokens, rankTargets } from '../../lib/targetRanking';
import { popOverlayHost, pushOverlayHost } from '../../stores/overlayHost';

const MAX_SUGGESTIONS = 20;
const PEOPLE_DEBOUNCE_MS = 300;

type PickKind = 'people' | 'channels';
/** What the period list shows: no period, a named one, one day or two typed days. */
type PeriodMode = '' | PeriodPreset | 'day' | 'custom';

interface Suggestion<T> {
  value: string;
  text: string;
  details: string | undefined;
  icon: string;
  pick: T;
}

const props = defineProps<{ open: boolean; filters: SearchFilters }>();
const emit = defineEmits<{ 'update:filters': [SearchFilters]; close: [] }>();

useScrollLock(() => props.open);

function copyOf(f: Readonly<SearchFilters>): SearchFilters {
  return { ...f, people: [...f.people], channels: [...f.channels] };
}

function modeOf(f: Readonly<SearchFilters>): PeriodMode {
  if (f.period) return f.period;
  if (f.dateFrom && f.dateFrom === f.dateTo) return 'day';
  return f.dateFrom || f.dateTo ? 'custom' : '';
}

const sheetRef = ref<HTMLElement | null>(null);
const dateRef = ref<(HTMLElement & { validity?: ValidityState; validationMessage?: string }) | null>(null);
const draft = shallowRef<SearchFilters>(copyOf(props.filters));
const periodMode = ref<PeriodMode>(modeOf(props.filters));
const queries = ref<Record<PickKind, string>>({ people: '', channels: '' });
const dateError = ref('');
const dateErrorId = `${useId()}-date-error`;
// A new key remounts the fields: half-typed text lives in the components.
const formKey = ref(0);

function patch(change: Partial<SearchFilters>) {
  draft.value = { ...draft.value, ...change };
}

function reset(filters: Readonly<SearchFilters>) {
  draft.value = copyOf(filters);
  periodMode.value = modeOf(filters);
  queries.value = { people: '', channels: '' };
  dateError.value = '';
  formKey.value += 1;
}

let hostEl: HTMLElement | null = null;
function syncOverlayHost(open: boolean) {
  if (open && !hostEl && sheetRef.value) {
    hostEl = sheetRef.value;
    pushOverlayHost(hostEl);
  } else if (!open && hostEl) {
    popOverlayHost(hostEl);
    hostEl = null;
  }
}

watch(
  () => props.open,
  (open) => {
    if (open) reset(props.filters);
    syncOverlayHost(open);
  },
);
onMounted(() => syncOverlayHost(props.open));
onBeforeUnmount(() => syncOverlayHost(false));

const targets = useAllTargets();
const accounts = computed(() => targets.value.accounts);

const debouncedName = ref('');
watch(
  () => queries.value.people,
  (typed, _before, onCleanup) => {
    if (!typed) {
      debouncedName.value = '';
      return;
    }
    const timer = setTimeout(() => (debouncedName.value = typed), PEOPLE_DEBOUNCE_MS);
    onCleanup(() => clearTimeout(timer));
  },
);
const found = useSearchPeople(debouncedName, accounts);
const isFindingPeople = computed(
  () =>
    isPersonQuery(queries.value.people) &&
    (debouncedName.value !== queries.value.people || found.value.isLoading),
);

const personValue = (p: { accountId: string; userId: string }) => `${p.accountId}:${p.userId}`;
const channelValue = (c: { accountId: string; channelId: string }) => `${c.accountId}:${c.channelId}`;

function details(...parts: (string | null | undefined)[]): string | undefined {
  return parts.filter(Boolean).join(', ') || undefined;
}

function serverName(label: string): string | null {
  return accounts.value.length > 1 ? label : null;
}

function personSuggestion(
  accountId: string,
  accountLabel: string,
  userId: string,
  t: { display_name: string; username?: string | null },
): Suggestion<SearchFilterPerson> {
  const pick = { accountId, userId, label: t.display_name || t.username || userId };
  return {
    value: personValue(pick),
    text: pick.label,
    details: details(t.username && `@${t.username}`, serverName(accountLabel)),
    icon: CHANNEL_KIND_ICON.person,
    pick,
  };
}

function matching(kind: PickKind, items: AccountTarget[]): AccountTarget[] {
  // An option shows a username as "@name", and the name itself has no "@".
  const tokens = queryTokens(queries.value[kind])
    .map((token) => token.replace(/^@/, ''))
    .filter(Boolean);
  // rankTargets only reorders, so the account fields are still there.
  return rankTargets(items.filter((t) => matchesTokens(t, tokens)), tokens) as AccountTarget[];
}

// Found people come after the direct conversations: they arrive late, and must
// not push aside the option Enter is about to choose.
const people = computed(() => {
  const direct = matching(
    'people',
    targets.value.items.filter((t) => t.channel_type === 'D' && t.mm_user_id),
  ).map((t) => personSuggestion(t.accountId, t.accountLabel, t.mm_user_id!, t));
  // Until the debounce fires, these are the people found for the previous text.
  const searched = debouncedName.value === queries.value.people
    ? found.value.people.map((p) =>
        personSuggestion(p.accountId, p.accountLabel, p.target.mm_user_id, p.target),
      )
    : [];
  const known = new Set(direct.map((s) => s.value));
  return [...direct, ...searched.filter((s) => !known.has(s.value))];
});

const channels = computed(() =>
  matching('channels', targets.value.items).map((t): Suggestion<SearchFilterChannel> => {
    const pick = { accountId: t.accountId, channelId: t.channel_id, label: t.display_name };
    return {
      value: channelValue(pick),
      text: t.display_name,
      details: channelMeta(t, serverName(t.accountLabel)),
      icon: channelKindIcon(t.channel_type),
      pick,
    };
  }),
);

function emptyText(kind: PickKind): string {
  if (targets.value.isLoading || targets.value.isPartial) return 'Laden...';
  if (kind === 'people' && isFindingPeople.value) return 'Zoeken...';
  if (kind === 'people' && !isPersonQuery(queries.value.people)) return 'Typ een naam';
  return kind === 'people' ? 'Geen personen gevonden' : 'Geen kanalen of gesprekken gevonden';
}

function helpText(kind: PickKind, isFull: boolean): string | undefined {
  if (isFull) {
    return kind === 'people'
      ? `Je kunt maximaal ${MAX_FILTER_PICKS} personen kiezen. Haal er een weg om een ander te kiezen.`
      : `Je kunt maximaal ${MAX_FILTER_PICKS} kanalen of gesprekken kiezen. Haal er een weg om een ander te kiezen.`;
  }
  const failed = new Set(targets.value.accountErrors.map((e) => e.label));
  if (kind === 'people') found.value.failedLabels.forEach((label) => failed.add(label));
  return failed.size > 0
    ? `De lijst is niet compleet: laden van ${[...failed].join(', ')} is mislukt.`
    : undefined;
}

const draftValues = computed<Record<PickKind, string[]>>(() => ({
  people: draft.value.people.map(personValue),
  channels: draft.value.channels.map(channelValue),
}));

// Without an option left the token field takes its input away, which is what
// a full field wants. In any other case one option has to stay.
function offered<T>(kind: PickKind, suggestions: Suggestion<T>[]): Suggestion<T>[] {
  const values = draftValues.value[kind];
  if (values.length >= MAX_FILTER_PICKS) return [];
  return suggestions.filter((s) => !values.includes(s.value)).slice(0, MAX_SUGGESTIONS);
}
const offeredPeople = computed(() => offered('people', people.value));
const offeredChannels = computed(() => offered('channels', channels.value));
const hasOption: Record<PickKind, { readonly value: boolean }> = {
  people: computed(() => offeredPeople.value.length > 0),
  channels: computed(() => offeredChannels.value.length > 0),
};

// Assigning `values`, an equal array included, makes the token field highlight
// its first option. So a new array comes with a pick, and when a field goes
// from no option to some or back: options that arrive late get no highlight
// otherwise. Not on every change of the list, which would move the highlight
// under the typing.
function valuesOf(kind: PickKind) {
  return computed(() => {
    void hasOption[kind].value;
    return [...draftValues.value[kind]];
  });
}
const pickedValues = { people: valuesOf('people'), channels: valuesOf('channels') };

function pickField<T extends { label: string }>(
  kind: PickKind,
  picked: T[],
  suggestions: Suggestion<T>[],
) {
  const values = pickedValues[kind].value;
  const isFull = values.length >= MAX_FILTER_PICKS;
  return {
    kind,
    values,
    picked: picked.map((p, i) => ({ value: values[i], text: p.label })),
    suggestions,
    isFull,
    helpText: helpText(kind, isFull),
    emptyText: emptyText(kind),
    query: queries.value[kind],
  };
}

const pickFields = computed(() => [
  {
    label: 'Van',
    placeholder: 'Zoek een persoon',
    ...pickField('people', draft.value.people, offeredPeople.value),
  },
  {
    label: 'In',
    placeholder: 'Zoek een kanaal of gesprek',
    ...pickField('channels', draft.value.channels, offeredChannels.value),
  },
]);

// Mattermost reads several senders as "any of them", so "Alleen mijn berichten"
// and a person under "Van" exclude each other.
function onOnlyMineChange(checked: boolean) {
  patch({ onlyMine: checked, ...(checked ? { people: [] } : {}) });
}

function onPickInput(kind: PickKind, e: Event) {
  // The native input event comes out of the shadow root as well, without a value.
  const typed = (e as CustomEvent<{ value?: unknown } | undefined>).detail?.value;
  if (typeof typed === 'string') queries.value[kind] = typed.trim();
}

function chosen<T>(values: string[], current: T[], valueOf: (t: T) => string, offered: Suggestion<T>[]): T[] {
  const known = new Map([
    ...offered.map((s) => [s.value, s.pick] as const),
    ...current.map((c) => [valueOf(c), c] as const),
  ]);
  return values
    .map((v) => known.get(v))
    .filter((p): p is T => p !== undefined)
    .slice(0, MAX_FILTER_PICKS);
}

async function onPickChange(kind: PickKind, e: CustomEvent<{ values: string[] }>) {
  const field = e.currentTarget as HTMLElement & { updateComplete?: Promise<unknown> };
  const { values } = e.detail;
  const before = draft.value[kind].length;
  if (kind === 'people') {
    const picked = chosen(values, draft.value.people, personValue, people.value);
    patch({ people: picked, ...(picked.length > 0 ? { onlyMine: false } : {}) });
  } else {
    patch({ channels: chosen(values, draft.value.channels, channelValue, channels.value) });
  }
  const now = draft.value[kind].length;
  // A pick empties the input without an input event, a removal leaves its text.
  if (now > before) queries.value[kind] = '';
  if (now > before && now === MAX_FILTER_PICKS) {
    // The input that had focus is about to go, and focus() then lands on a token.
    await nextTick();
    await field.updateComplete;
    field.focus();
  }
}

function onPeriodModeChange(e: Event) {
  const mode = (e.currentTarget as HTMLSelectElement).value as PeriodMode;
  periodMode.value = mode;
  dateError.value = '';
  if (mode === 'custom') {
    patch({ period: null });
  } else if (mode === 'day') {
    const day = draft.value.dateFrom ?? draft.value.dateTo;
    patch({ period: null, dateFrom: day, dateTo: day });
  } else {
    patch({ period: mode || null, dateFrom: null, dateTo: null });
  }
}

const period = computed(() => {
  const { dateFrom, dateTo } = draft.value;
  return dateFrom || dateTo ? `${dateFrom ?? ''}/${dateTo ?? ''}` : '';
});

function readDateError() {
  const field = dateRef.value;
  dateError.value =
    field?.validity?.valid === false
      ? field.validationMessage || 'Vul een geldige datum in.'
      : '';
}

function onPeriodChange(e: CustomEvent<{ value: string }>) {
  const [from, to] = e.detail.value.split('/');
  patch({ dateFrom: from || null, dateTo: to || null });
  readDateError();
}

function onDayChange(e: CustomEvent<{ value: string }>) {
  const day = e.detail.value || null;
  patch({ dateFrom: day, dateTo: day });
  readDateError();
}

function apply() {
  readDateError();
  if (dateError.value) {
    dateRef.value?.focus();
    return;
  }
  const next = copyOf(draft.value);
  if (next.dateFrom && next.dateTo && next.dateFrom > next.dateTo) {
    [next.dateFrom, next.dateTo] = [next.dateTo, next.dateFrom];
  }
  emit('update:filters', next);
  emit('close');
}

// Also fires once the parent has closed the sheet, which it knows already.
function onSheetClose() {
  if (props.open) emit('close');
}
</script>

<template>
  <Teleport to="body">
    <nldd-sheet
      ref="sheetRef"
      width="480px"
      :open="open || undefined"
      @close.self="onSheetClose"
    >
      <nldd-page
        sticky-header
        sticky-footer
      >
        <nldd-top-title-bar
          slot="header"
          text="Filters"
          :heading-level="2"
          dismiss-text="Annuleren"
        />
        <nldd-simple-section :key="formKey">
          <nldd-container gap="24">
            <nldd-switch-field
              label="Alleen mijn berichten"
              :checked="draft.onlyMine || undefined"
              @change="onOnlyMineChange($event.detail.checked)"
            />

            <nldd-form-field
              v-for="field in pickFields"
              :key="field.kind"
              :label="field.label"
              :help-text="field.helpText"
            >
              <nldd-token-field
                no-filter
                no-spellcheck
                autocomplete="off"
                :placeholder="field.placeholder"
                :values="field.values"
                @input="onPickInput(field.kind, $event)"
                @change="onPickChange(field.kind, $event)"
              >
                <nldd-menu
                  :max-items="8"
                  :translations="field.suggestions.length === 0
                    ? { 'components.menu.one-result-text': field.emptyText }
                    : {}"
                >
                  <!-- Keyed by position, so the highlighted option stays the
                       first one while the list changes under the typing. -->
                  <nldd-menu-item
                    v-for="(s, i) in field.suggestions"
                    :key="`${field.values.length}-${i}`"
                    :value="s.value"
                    :text="s.text"
                    :details="s.details"
                    :icon="s.icon"
                    :query="field.query"
                  />
                  <nldd-menu-item
                    v-if="field.suggestions.length === 0 && !field.isFull"
                    key="empty"
                    disabled
                    :text="field.emptyText"
                  />
                  <!-- Hidden by the field, which reads a token's name from them. -->
                  <nldd-menu-item
                    v-for="p in field.picked"
                    :key="p.value"
                    :value="p.value"
                    :text="p.text"
                  />
                </nldd-menu>
              </nldd-token-field>
            </nldd-form-field>

            <nldd-form-field label="Periode">
              <nldd-dropdown>
                <select
                  :value="periodMode"
                  @change="onPeriodModeChange"
                >
                  <option value="">
                    Altijd
                  </option>
                  <option
                    v-for="p in PERIOD_PRESETS"
                    :key="p.value"
                    :value="p.value"
                  >
                    {{ p.label }}
                  </option>
                  <option value="day">
                    Eén dag
                  </option>
                  <option value="custom">
                    Eigen periode
                  </option>
                </select>
              </nldd-dropdown>
            </nldd-form-field>

            <nldd-form-field
              v-if="periodMode === 'day' || periodMode === 'custom'"
              :key="periodMode"
              :label="periodMode === 'day' ? 'Dag' : 'Eerste en laatste dag'"
            >
              <nldd-date-field
                v-if="periodMode === 'day'"
                ref="dateRef"
                max="today"
                width="full"
                :value="draft.dateFrom ?? ''"
                :invalid="!!dateError || undefined"
                :unmet="dateError ? dateErrorId : undefined"
                @change="onDayChange"
              />
              <nldd-date-field
                v-else
                ref="dateRef"
                range
                max="today"
                width="full"
                :value="period"
                :invalid="!!dateError || undefined"
                :unmet="dateError ? dateErrorId : undefined"
                @change="onPeriodChange"
              />
              <nldd-validation-list>
                <nldd-validation-item :id="dateErrorId">
                  {{ dateError }}
                </nldd-validation-item>
              </nldd-validation-list>
            </nldd-form-field>

            <nldd-switch-field
              label="Ook in gearchiveerde kanalen"
              :checked="draft.includeArchived || undefined"
              @change="patch({ includeArchived: $event.detail.checked })"
            />

            <!-- No label on the form-field: nldd-switch-field renders its own. -->
            <nldd-form-field help-text="Zonder andere woordvormen, zoals meervoud en vervoegingen.">
              <nldd-switch-field
                label="Zoek precies wat ik typ"
                :checked="draft.exactWords || undefined"
                @change="patch({ exactWords: $event.detail.checked })"
              />
            </nldd-form-field>
          </nldd-container>
        </nldd-simple-section>
        <nldd-container
          slot="footer"
          padding="16"
        >
          <nldd-button-group width="full">
            <nldd-button
              appearance="primary"
              text="Toepassen"
              @click="apply"
            />
            <nldd-button
              appearance="secondary"
              text="Wis filters"
              @click="reset(EMPTY_FILTERS)"
            />
          </nldd-button-group>
        </nldd-container>
      </nldd-page>
    </nldd-sheet>
  </Teleport>
</template>
