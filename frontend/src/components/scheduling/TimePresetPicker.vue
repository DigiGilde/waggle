<!--
  Shared popover-shell for time-pickers. Consumed by:
    - BubbleMenuButton (snooze / bubble-up): preset list + "Pop!" clear-action
    - SchedulePopover (scheduled-send): preset list + abort-on-thread-change
      checkbox + "Annuleer planning" clear-action

  Shape: an optional "before" slot above the presets (the destination choice
  and the mark-done checkbox live there - they apply to either send path), an
  optional labelled group (heading + role="group", set via `groupLabel`)
  wrapping a "group-before" slot (the abort-on-change checkbox) and the
  presets - scheduling-only options sit inside the group they apply to, not
  above it. A list of presets, an optional
  clear-action with custom label ("Pop!" vs "Annuleer planning"), and a
  "Zelf kiezen..." path that swaps in an nldd-date-field and an nldd-time-field.
  Two fields rather than one native `datetime-local`: that widget hides the
  popover's submit button while open, leaving no obvious confirm-affordance
  after picking a date.

  Anchoring: 'above' (snooze, bottom-of-card), 'below-right' (scheduled-send
  dropdown anchored to the chevron) or 'below-left' (a trigger at the left edge
  of its window). nldd-popover flips and shifts from there, and is a bottom
  sheet on a phone.

  Rendering: teleported out of the card or button it is opened from, so its
  events do not bubble through them. A popover only stays usable over a modal
  as a descendant of it, hence overlayHost.

  `data-overlay` makes isOverlayOpen() see this popover, so document-level
  shortcuts stop firing while it is open.
-->
<script setup lang="ts">
import { computed, ref, watch, onMounted, onBeforeUnmount, onUnmounted, nextTick, useId } from 'vue';

import { deepActiveElement } from '../../lib/deepActiveElement';
import { loopTab } from '../../lib/loopTab';
import { toLocalDatetimeInput, type CustomMoment, type TimePreset } from '../../lib/scheduledTime';
import { overlayHost } from '../../stores/overlayHost';

export interface TimePresetPickerProps {
  presets: TimePreset[];
  /** Anchor position for the popover. */
  anchor?: 'above' | 'below-left' | 'below-right';
  /** Custom-input default when "Zelf kiezen..." is opened. Defaults to tomorrow 08:00. */
  customDefault?: Date;
  /** Min ISO for the custom input (defaults to a minute from now). */
  minDate?: Date;
  /** Bottom-of-list clear action (e.g. "Pop!" / "Annuleer planning"). */
  clearAction?: { label: string; onClick: () => void };
  /** Label of the primary submit button on the custom path. */
  submitLabel?: string;
  /** Label for the "Zelf kiezen..." entry. */
  pickCustomLabel?: string;
  /** Element the popover hangs off; pressing it again closes the popover. */
  triggerRef?: HTMLElement | null;
  /** Accessible name of the dialog; widens when the panel carries more than time. */
  dialogLabel?: string;
  /** Heading for the group wrapping the presets and any `#group-before` slot
   * content. Omit for a plain preset list with no heading or `role="group"`
   * (e.g. BubbleMenuButton). */
  groupLabel?: string;
  /** Date and time typed under "Zelf kiezen…" in an earlier visit. Owned by the
   * parent, which outlives this popover; cleared once a time is picked. */
  moment?: CustomMoment;
}

const FAR_FUTURE_THRESHOLD_DAYS = 60;
const DEFAULT_TIME = '08:00';
// The backend refuses a moment less than a minute ahead.
const MIN_LEAD_MS = 60_000;

/** Split a Date into local `yyyy-mm-dd` and `hh:mm` strings. */
function splitLocalDatetime(d: Date): { date: string; time: string } {
  const [date, time] = toLocalDatetimeInput(d).split('T');
  return { date, time };
}

/** Default custom-input start: tomorrow at 08:00 local. */
function defaultCustomStart(): Date {
  const t = new Date();
  t.setDate(t.getDate() + 1);
  t.setHours(8, 0, 0, 0);
  return t;
}

const props = withDefaults(defineProps<TimePresetPickerProps>(), {
  anchor: 'above',
  submitLabel: 'Plannen',
  pickCustomLabel: 'Zelf kiezen…',
  dialogLabel: 'Plannen',
});

const emit = defineEmits<{
  select: [iso: string];
  close: [];
  'update:moment': [moment: CustomMoment | undefined];
}>();

const showCustom = ref(false);

const initialDate = props.customDefault ? new Date(props.customDefault) : defaultCustomStart();
const customDate = ref(props.moment?.date ?? splitLocalDatetime(initialDate).date);
const customTime = ref(
  props.moment?.time
    ?? (props.customDefault ? splitLocalDatetime(props.customDefault).time : DEFAULT_TIME),
);

type PopoverElement = HTMLElement & { anchorElement: Element | null; open: boolean };
const rootRef = ref<PopoverElement | null>(null);
const groupHeadingId = useId();
const timeErrorId = useId();
const dateErrorId = useId();

// A rejected entry stays in the field while its value reads ''; the message
// is NLDD's own.
const timeError = ref('');
const dateError = ref('');
const dateInvalid = computed(() => !!dateError.value || undefined);

// The host has no `validity`/`validationMessage`; NLDD exposes `internals`.
function fieldError(e: Event): string {
  return (e.currentTarget as HTMLElement & { internals?: ElementInternals }).internals
    ?.validationMessage ?? '';
}

// Refreshed on each edit and on submit, not on a timer.
const now = ref(Date.now());

function onTimeChange(e: CustomEvent<{ value: string }>) {
  now.value = Date.now();
  customTime.value = e.detail.value;
  timeError.value = fieldError(e);
  keepMoment();
}

function onDateChange(e: CustomEvent<{ value: string }>) {
  now.value = Date.now();
  customDate.value = e.detail.value;
  dateError.value = fieldError(e);
  keepMoment();
}

// A click beside the popover closes it, so what was typed has to outlive it. A rejected entry reads '' and leaves the last good one in place.
function keepMoment() {
  if (!customDate.value || !customTime.value) return;
  emit('update:moment', { date: customDate.value, time: customTime.value });
}

const combinedValue = computed(() =>
  customDate.value && customTime.value ? `${customDate.value}T${customTime.value}` : '',
);

const customDays = computed(() =>
  combinedValue.value
    ? Math.floor((new Date(combinedValue.value).getTime() - Date.now()) / 86_400_000)
    : 0,
);

const showFarFutureNote = computed(() => customDays.value > FAR_FUTURE_THRESHOLD_DAYS);

const displaySubmitLabel = computed(() =>
  showFarFutureNote.value
    ? `${props.submitLabel} (over ${customDays.value} dagen)`
    : props.submitLabel,
);

const earliest = computed(
  () => props.minDate ?? new Date(Math.ceil((now.value + MIN_LEAD_MS) / 60_000) * 60_000),
);

const minDateString = computed(() => splitLocalDatetime(earliest.value).date);

const tooSoon = computed(
  () => !!combinedValue.value && new Date(combinedValue.value) < earliest.value,
);

// Not NLDD's `min` on the time field: a time it rejected under that min keeps
// value '' after the min is lifted again (today -> tomorrow).
const timeMessage = computed(() => {
  if (timeError.value) return timeError.value;
  if (!tooSoon.value || customDate.value !== minDateString.value) return '';
  return `Vul een tijd in vanaf ${splitLocalDatetime(earliest.value).time}`;
});
const timeInvalid = computed(() => !!timeMessage.value || undefined);

const PLACEMENT = {
  above: 'top-start',
  'below-left': 'bottom-start',
  'below-right': 'bottom-end',
} as const;

function select(iso: string) {
  emit('update:moment', undefined);
  emit('select', iso);
}

function clear() {
  emit('update:moment', undefined);
  props.clearAction?.onClick();
}

function submitCustom() {
  now.value = Date.now();
  if (!combinedValue.value || tooSoon.value) return;
  const iso = new Date(combinedValue.value).toISOString();
  select(iso);
}

// Keep focus inside the dialog across the preset<->custom swap. A control we
// just (un)mounted would otherwise drop focus to <body>, out of reach of Tab and
// Escape. Focus the popover itself, not a field, so the date field is not
// auto-highlighted as if it were the active control.
// Submitting is via the explicit button, so the fields need no Enter handler.
watch(showCustom, async () => {
  // The fields remount without the rejected text, so its error would be stale.
  timeError.value = '';
  dateError.value = '';
  now.value = Date.now();
  await nextTick();
  rootRef.value?.focus();
});

// Escape steps back from the custom view; from the presets nldd-popover closes
// itself. Capture on the popover, because its own listener sits on that same
// element. An Escape from inside comes through the container instead, after an
// open calendar has had the chance to take it.
function stepBack(e: KeyboardEvent) {
  if (!showCustom.value) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  showCustom.value = false;
}

// Pressing the trigger closes the popover by light dismiss, and the click that
// follows toggles the parent. Reporting the close before that click would make
// it open the popover again. On touch the click comes a while after pointerup.
const CLICK_WAIT_MS = 400;
let pressingTrigger = false;
let closedByPress = false;
let clickTimer: ReturnType<typeof setTimeout> | undefined;

const onTrigger = (e: Event) => !!props.triggerRef && e.composedPath().includes(props.triggerRef);

function onPointerDown(e: PointerEvent) {
  clearTimeout(clickTimer);
  pressingTrigger = onTrigger(e);
}

// A press that slid off the trigger gets no click.
function onPointerEnd() {
  if (!pressingTrigger) return;
  clickTimer = setTimeout(() => {
    pressingTrigger = false;
    if (closedByPress) emit('close');
  }, CLICK_WAIT_MS);
}

// After the parent's own handler, which usually unmounted this by then. A
// trigger without one (the Postvak menu's) still has to close the popover.
function onClick(e: MouseEvent) {
  if (!pressingTrigger || !onTrigger(e)) return;
  clearTimeout(clickTimer);
  clickTimer = setTimeout(() => {
    pressingTrigger = false;
    emit('close');
  });
}

function onPopoverClose() {
  if (pressingTrigger) closedByPress = true;
  else emit('close');
}

let focusBefore: HTMLElement | null = null;

onMounted(() => {
  // Nothing has focus when the menu item that opened this is already gone.
  const active = deepActiveElement();
  focusBefore = active && active !== document.body ? active : props.triggerRef ?? null;
  document.addEventListener('pointerdown', onPointerDown, true);
  document.addEventListener('pointerup', onPointerEnd, true);
  document.addEventListener('pointercancel', onPointerEnd, true);
  document.addEventListener('click', onClick, true);
  const el = rootRef.value;
  if (!el) return;
  el.anchorElement = props.triggerRef ?? null;
  // Not show(): before the element's first render, that render closes it again.
  el.open = true;
});
watch(() => props.triggerRef, (trigger) => {
  if (rootRef.value) rootRef.value.anchorElement = trigger ?? null;
});

// Picking a time unmounts the popover while it is open, so it never gets to
// hand focus back itself. Focus the user moved elsewhere stays there.
onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onPointerDown, true);
  document.removeEventListener('pointerup', onPointerEnd, true);
  document.removeEventListener('pointercancel', onPointerEnd, true);
  document.removeEventListener('click', onClick, true);
  clearTimeout(clickTimer);
  const active = document.activeElement;
  if (!active || active === document.body || rootRef.value?.contains(active)) focusBefore?.focus();
});

// On its way out nldd-popover takes both off a plain button, also when it did
// not put them there.
onUnmounted(() => {
  const trigger = props.triggerRef;
  if (trigger?.localName !== 'button') return;
  trigger.setAttribute('aria-haspopup', 'dialog');
  trigger.setAttribute('aria-expanded', 'false');
});
</script>

<template>
  <Teleport :to="overlayHost">
    <nldd-popover
      ref="rootRef"
      role="dialog"
      data-overlay
      :accessible-label="dialogLabel"
      :placement="PLACEMENT[anchor]"
      @click.stop
      @close="onPopoverClose"
      @keydown.esc.capture.self="stepBack"
      @keydown.tab.capture="rootRef && loopTab(rootRef, $event)"
    >
      <nldd-container
        padding="16"
        gap="16"
        @keydown.esc="stepBack"
      >
        <!-- Rendered in both views so a choice made here stays visible after
             stepping into "Zelf kiezen…". -->
        <template v-if="$slots.before">
          <slot name="before" />
          <nldd-divider />
        </template>

        <nldd-container
          gap="16"
          :role="groupLabel ? 'group' : undefined"
          :aria-labelledby="groupLabel ? groupHeadingId : undefined"
        >
          <div
            v-if="groupLabel"
            :id="groupHeadingId"
          >
            {{ groupLabel }}
          </div>
          <slot name="group-before" />

          <nldd-list
            v-if="!showCustom"
            dividers="never"
            accessible-label="Tijdstippen"
          >
            <nldd-list-item
              v-for="p in presets"
              :key="p.key"
              button
              data-menu-item
              @click="select(p.iso)"
            >
              <nldd-text-cell :text="p.label" />
            </nldd-list-item>
            <nldd-list-item
              button
              data-menu-item
              @click="showCustom = true"
            >
              <nldd-text-cell :text="pickCustomLabel" />
            </nldd-list-item>
            <nldd-list-item
              v-if="clearAction"
              button
              data-menu-item
              @click="clear"
            >
              <nldd-text-cell
                color="critical"
                :text="clearAction.label"
              />
            </nldd-list-item>
          </nldd-list>

          <template v-else>
            <nldd-button
              appearance="neutral-tinted"
              size="sm"
              start-icon="chevron-left-small"
              text="Terug"
              @click="showCustom = false"
            />
            <nldd-form-field
              label="Datum"
              :help-text="showFarFutureNote ? `Dat is ${customDays} dagen vanaf nu. Zeker weten?` : undefined"
            >
              <nldd-date-field
                width="full"
                :value="customDate"
                :min="minDateString"
                :invalid="dateInvalid"
                :unmet="dateInvalid && dateErrorId"
                @change="onDateChange"
              >
                <nldd-date-picker
                  slot="picker"
                  week-numbers
                />
              </nldd-date-field>
              <nldd-validation-list>
                <nldd-validation-item :id="dateErrorId">
                  {{ dateError }}
                </nldd-validation-item>
              </nldd-validation-list>
            </nldd-form-field>
            <nldd-form-field label="Tijd">
              <nldd-time-field
                width="full"
                :value="customTime"
                :invalid="timeInvalid"
                :unmet="timeInvalid && timeErrorId"
                @change="onTimeChange"
              />
              <nldd-validation-list>
                <nldd-validation-item :id="timeErrorId">
                  {{ timeMessage }}
                </nldd-validation-item>
              </nldd-validation-list>
            </nldd-form-field>
            <nldd-button
              appearance="primary"
              :text="displaySubmitLabel"
              :disabled="!combinedValue || tooSoon"
              @click="submitCustom"
            />
          </template>
        </nldd-container>
      </nldd-container>
    </nldd-popover>
  </Teleport>
</template>
