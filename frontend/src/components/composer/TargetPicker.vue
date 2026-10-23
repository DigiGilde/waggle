<!--
  TargetPicker - WCAG 1.2 combobox for choosing where a new message goes: one of
  your channels/conversations, or a person to start a DM with. Account-scoped.

  nldd-combo-box exists but is deliberately not used: its options are text + icon
  only (no second line for the team name / @username) and it shows the selection
  as input text rather than a removable chip. So this drives a native
  <input role="combobox"> with aria-activedescendant + a role="listbox" popup,
  built from NLDD tokens and an nldd-icon-button. The input filters the account's
  targets client-side; typing >=2 chars also searches people (debounced) to start
  a new DM. Selecting collapses to a removable chip. See issue #209.
-->
<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';

import { usePeopleSearch, useTargets } from '../../api/mmCompose';
import { matchesTokens, queryTokens, rankTargets } from '../../lib/targetRanking';
import type { Target } from '../../types/api';

const props = withDefaults(
  defineProps<{
    accountId: string | null;
    modelValue: Target | null;
    label?: string;
  }>(),
  { label: 'Aan' },
);

const emit = defineEmits<{ 'update:modelValue': [Target | null] }>();

const query = ref('');
const debounced = ref('');
let debounceTimer: ReturnType<typeof setTimeout> | null = null;
watch(query, (q) => {
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    debounced.value = q;
  }, 250);
});

const accountRef = computed(() => props.accountId);
const targetsQuery = useTargets(accountRef);
const peopleQuery = usePeopleSearch(accountRef, debounced);

const open = ref(false);
const activeIndex = ref(-1);
const inputEl = ref<HTMLInputElement | null>(null);
const chipRemoveEl = ref<HTMLElement | null>(null);

// Every token must appear in the name, @username or team name, so "off topic
// groep x" finds the "off-topic" channel in team "groep x".
const tokens = computed(() => queryTokens(query.value));

const filteredTargets = computed<Target[]>(() => {
  const items = targetsQuery.data.value?.items ?? [];
  if (tokens.value.length === 0) return items;
  return items.filter((t) => matchesTokens(t, tokens.value));
});

// People results are new-DM candidates; drop anyone already reachable as an
// existing conversation so the same person never shows twice.
const peopleResults = computed<Target[]>(() => {
  const known = new Set(
    (targetsQuery.data.value?.items ?? [])
      .map((t) => t.mm_user_id)
      .filter((x): x is string => !!x),
  );
  return (peopleQuery.data.value?.items ?? []).filter(
    (p) => p.mm_user_id && !known.has(p.mm_user_id),
  );
});

const options = computed<Target[]>(() =>
  rankTargets([...filteredTargets.value, ...peopleResults.value], tokens.value),
);
const optionKey = (t: Target) => t.channel_id ?? `person:${t.mm_user_id}`;

const listboxId = 'target-picker-listbox';
const optionId = (i: number) => `target-option-${i}`;
const activeDescendant = computed(() =>
  open.value && activeIndex.value >= 0 ? optionId(activeIndex.value) : undefined,
);

const isLoading = computed(
  () => targetsQuery.isLoading.value || (debounced.value.length >= 2 && peopleQuery.isFetching.value),
);
const showEmpty = computed(
  () => open.value && !isLoading.value && options.value.length === 0,
);

function iconFor(t: Target): string {
  if (t.kind === 'channel') return 'message-rectangle-text';
  if (t.channel_type === 'G') return 'person-2';
  return 'person';
}

function subtitleFor(t: Target): string {
  if (t.kind === 'person') return t.username ? `@${t.username}` : 'Nieuw direct bericht';
  if (t.kind === 'channel') return t.team_display_name ?? 'Kanaal';
  return 'Gesprek';
}

function openList() {
  open.value = true;
}
function closeList() {
  open.value = false;
  activeIndex.value = -1;
}

function select(t: Target) {
  emit('update:modelValue', t);
  query.value = '';
  debounced.value = '';
  closeList();
  // The input just unmounted (chip shown); keep focus in the field.
  nextTick(() => chipRemoveEl.value?.focus());
}

function onBlur() {
  // Leaving the combobox closes the popup so aria-expanded is truthful and the
  // listbox stops obscuring the fields below. Option clicks use @mousedown.prevent,
  // so a selection never blurs the input first.
  closeList();
}

/** Focus the field's active control (parent calls this when the overlay opens). */
function focus() {
  if (inputEl.value) inputEl.value.focus();
  else chipRemoveEl.value?.focus();
}
defineExpose({ focus });

// Announced to AT via a polite live region (the input keeps DOM focus).
const statusMessage = computed(() => {
  if (!open.value) return '';
  if (isLoading.value) return 'Bezig met laden';
  if (options.value.length === 0) return query.value.trim().length >= 2 ? 'Geen resultaten' : '';
  return `${options.value.length} resultaten beschikbaar`;
});

function clearSelection() {
  emit('update:modelValue', null);
  nextTick(() => {
    inputEl.value?.focus();
    openList();
  });
}

function move(delta: number) {
  if (!open.value) {
    openList();
    return;
  }
  const n = options.value.length;
  if (n === 0) return;
  activeIndex.value = (activeIndex.value + delta + n) % n;
}

function onKeydown(e: KeyboardEvent) {
  switch (e.key) {
    case 'ArrowDown':
      e.preventDefault();
      move(1);
      break;
    case 'ArrowUp':
      e.preventDefault();
      move(-1);
      break;
    case 'Home':
      if (open.value && options.value.length) {
        e.preventDefault();
        activeIndex.value = 0;
      }
      break;
    case 'End':
      if (open.value && options.value.length) {
        e.preventDefault();
        activeIndex.value = options.value.length - 1;
      }
      break;
    case 'Enter': {
      const opt = open.value && activeIndex.value >= 0 ? options.value[activeIndex.value] : undefined;
      if (opt) {
        e.preventDefault();
        select(opt);
      }
      break;
    }
    case 'Escape':
      if (open.value) {
        e.preventDefault();
        e.stopPropagation();
        closeList();
      }
      break;
  }
}

// People results arrive late and can rank above the active option; follow it,
// so Enter never selects whatever slid under the cursor.
watch(options, (opts, prev) => {
  const active = prev?.[activeIndex.value];
  const moved = active ? opts.findIndex((o) => optionKey(o) === optionKey(active)) : -1;
  if (moved !== -1) activeIndex.value = moved;
  else if (activeIndex.value >= opts.length) activeIndex.value = opts.length - 1;
});

// A late-arriving accountId (e.g. accounts loaded after mount) should not leave
// a stale selection from a different server.
watch(accountRef, () => {
  if (props.modelValue) emit('update:modelValue', null);
});
</script>

<template>
  <div
    :class="$style.wrap"
    role="group"
    :aria-labelledby="`${listboxId}-label`"
  >
    <!-- Group label, not a control label: the labelled control (the combobox
         input) unmounts once a chip is chosen, so a `for` would dangle. The
         input keeps its own aria-labelledby to this id. -->
    <span
      :id="`${listboxId}-label`"
      :class="$style.label"
    >
      {{ label }}
    </span>

    <!-- Selected: collapse to a removable chip. -->
    <div
      v-if="modelValue"
      :class="$style.chip"
      data-testid="target-chip"
    >
      <nldd-icon
        :icon="iconFor(modelValue)"
        size="16"
        aria-hidden="true"
      />
      <span :class="$style.chipName">{{ modelValue.display_name }}</span>
      <nldd-icon-button
        ref="chipRemoveEl"
        icon="dismiss"
        appearance="neutral-transparent"
        size="sm"
        :accessible-label="`Verwijder ${modelValue.display_name}`"
        @click="clearSelection"
      />
    </div>

    <!-- Combobox -->
    <div
      v-else
      :class="$style.comboWrap"
    >
      <nldd-icon
        icon="magnifier"
        size="16"
        :class="$style.searchIcon"
        aria-hidden="true"
      />
      <input
        :id="`${listboxId}-input`"
        ref="inputEl"
        v-model="query"
        :class="$style.input"
        type="text"
        role="combobox"
        aria-autocomplete="list"
        :aria-expanded="open"
        :aria-controls="listboxId"
        :aria-activedescendant="activeDescendant"
        :aria-labelledby="`${listboxId}-label`"
        autocomplete="off"
        placeholder="Kies een kanaal of persoon"
        @focus="openList"
        @input="openList"
        @keydown="onKeydown"
        @blur="onBlur"
      >
      <div
        class="visually-hidden"
        role="status"
        aria-live="polite"
      >
        {{ statusMessage }}
      </div>
      <ul
        v-show="open"
        :id="listboxId"
        :class="$style.listbox"
        role="listbox"
        :aria-label="label"
      >
        <li
          v-for="(opt, i) in options"
          :id="optionId(i)"
          :key="optionKey(opt)"
          :class="[$style.option, { [$style.active]: i === activeIndex }]"
          role="option"
          :aria-selected="i === activeIndex"
          @mousedown.prevent="select(opt)"
          @mousemove="activeIndex = i"
        >
          <nldd-icon
            :icon="iconFor(opt)"
            size="16"
            :class="$style.optIcon"
            aria-hidden="true"
          />
          <span :class="$style.optText">
            <span :class="$style.optName">{{ opt.display_name }}</span>
            <span :class="$style.optSub">{{ subtitleFor(opt) }}</span>
          </span>
        </li>
        <li
          v-if="showEmpty"
          :class="$style.empty"
          role="presentation"
        >
          {{ query.trim().length >= 2 ? 'Niets gevonden' : 'Typ om te zoeken' }}
        </li>
        <li
          v-else-if="isLoading"
          :class="$style.empty"
          role="presentation"
        >
          Bezig met laden...
        </li>
      </ul>
    </div>
  </div>
</template>

<style module>
.wrap {
  display: flex;
  flex-direction: column;
  gap: var(--primitives-space-4);
}

.label {
  color: var(--semantics-content-color);
  font-weight: var(--primitives-font-weight-body-medium);
}

.comboWrap {
  position: relative;
}

.searchIcon {
  position: absolute;
  left: var(--primitives-space-8);
  top: 50%;
  transform: translateY(-50%);
  color: var(--semantics-content-secondary-color);
  pointer-events: none;
}

/* .comboWrap .input (specificity 0,2,0) so this beats the global
   `input[type="text"] { padding }` rule (0,1,1); a bare `.input` (0,1,0) loses,
   which is why the left inset never cleared the search icon before. */
.comboWrap .input {
  width: 100%;
  box-sizing: border-box;
  /* Left inset clears the absolutely-positioned search icon (at --primitives-space-8, ~14px
     wide) plus a gap, so the magnifier never overlaps the placeholder. */
  padding: var(--primitives-space-8) var(--primitives-space-12) var(--primitives-space-8) calc(var(--primitives-space-8) + 1.5rem);
  border: 1px solid var(--semantics-dividers-color);
  border-radius: var(--primitives-corner-radius-sm);
  background: var(--semantics-surfaces-base-background-color);
  color: var(--semantics-content-color);
  font-size: var(--primitives-font-size-90);
}

.listbox {
  position: absolute;
  z-index: 20;
  left: 0;
  right: 0;
  top: calc(100% + var(--primitives-space-4));
  max-height: 16rem;
  overflow-y: auto;
  margin: 0;
  padding: var(--primitives-space-4);
  list-style: none;
  /* Frame as nldd-menu draws one: radius + shadow, no border. */
  background: var(--semantics-surfaces-base-background-color);
  border-radius: var(--semantics-overlays-corner-radius);
  box-shadow: var(--semantics-overlays-box-shadow);
}

.option {
  display: flex;
  align-items: center;
  gap: var(--primitives-space-8);
  padding: var(--primitives-space-8);
  border-radius: var(--primitives-corner-radius-xs);
  cursor: pointer;
  color: var(--semantics-content-color);
}

.active {
  background: var(--semantics-buttons-neutral-tinted-background-color);
}

.optIcon {
  flex-shrink: 0;
  color: var(--semantics-content-secondary-color);
}

.optText {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.optName {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.optSub {
  color: var(--semantics-content-secondary-color);
  font-size: var(--primitives-font-size-80);
}

.empty {
  padding: var(--primitives-space-8);
  color: var(--semantics-content-secondary-color);
  text-align: center;
  cursor: default;
}

/* A filled "Aan" field: same border, radius and inset as the combobox input, so
   picking a target keeps the field frame instead of collapsing to a loose pill. */
.chip {
  display: flex;
  align-items: center;
  gap: var(--primitives-space-8);
  width: 100%;
  box-sizing: border-box;
  padding: var(--primitives-space-8) var(--primitives-space-12);
  border: 1px solid var(--semantics-dividers-color);
  border-radius: var(--primitives-corner-radius-sm);
  background: var(--semantics-surfaces-base-background-color);
  color: var(--semantics-content-color);
}

.chipName {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
