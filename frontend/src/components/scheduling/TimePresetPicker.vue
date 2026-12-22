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
  "Zelf kiezen..." path that swaps in an nldd-time-field and an nldd-date-field.
  Two fields rather than one native `datetime-local`: that widget hides the
  popover's submit button while open, leaving no obvious confirm-affordance
  after picking a date.

  Anchoring: 'above' (snooze, bottom-of-card), 'below-right' (scheduled-send
  dropdown anchored to the chevron) or 'below-left' (a trigger at the left edge
  of its window).

  Rendering: the menu is Teleported to <body> so it escapes any overflow:hidden
  ancestor (notably NLDD card's inner shadow-DOM clip). It is position:fixed and
  anchored to the triggerRef's getBoundingClientRect (viewport coords); no scroll
  offset is added, so it stays anchored even when the page is scrolled.

  aria-modal="true" on the root (same idiom as ImageLightbox) is what makes
  isOverlayOpen() see this popover: its DOM-query fallback keys off that
  attribute, so document-level shortcuts stop firing the moment this opens,
  same as behind a real modal.
-->
<script setup lang="ts">
import { computed, ref, watch, onMounted, onBeforeUnmount, nextTick, useId } from 'vue';

import { useFocusTrap } from '../../composables/useFocusTrap';
import { toLocalDatetimeInput, type TimePreset } from '../../lib/scheduledTime';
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
  /** Trigger element to exclude from outside-click detection. */
  triggerRef?: HTMLElement | null;
  /** Accessible name of the dialog; widens when the panel carries more than time. */
  dialogLabel?: string;
  /** Heading for the group wrapping the presets and any `#group-before` slot
   * content. Omit for a plain preset list with no heading or `role="group"`
   * (e.g. BubbleMenuButton). */
  groupLabel?: string;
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
}>();

const showCustom = ref(false);

const initialDate = props.customDefault ? new Date(props.customDefault) : defaultCustomStart();
const customDate = ref(splitLocalDatetime(initialDate).date);
const customTime = ref(props.customDefault ? splitLocalDatetime(props.customDefault).time : DEFAULT_TIME);

const rootRef = ref<HTMLElement | null>(null);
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
}

function onDateChange(e: CustomEvent<{ value: string }>) {
  now.value = Date.now();
  customDate.value = e.detail.value;
  dateError.value = fieldError(e);
}

// The popover is Teleported to <body>, outside any modal's focus trap, so it
// gets its own: focus enters the dialog on open and returns to the trigger on
// close. This is what makes the plan-button keyboard-reachable (WCAG 2.1.1).
useFocusTrap(rootRef);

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

// --- Teleport positioning ---
// The menu is rendered in <body> via <Teleport> to escape overflow:hidden on
// NLDD card's inner shadow-DOM. We compute fixed-position coords from the
// trigger's bounding rect and fit the menu in the viewport: open in the
// anchor's preferred direction, flip to the side with more room when the menu
// would overflow, cover the trigger when neither side fits, and cap the height
// with an internal scroll as a last resort.
//
// CSP-strict: setProperty bypasses style-src 'self', whereas :style="{...}"
// produces an inline style attribute the policy blocks.

const GAP = 4; // px between trigger and menu edge
const VIEWPORT_MARGIN = 8; // min gap to the viewport edge
const MENU_MIN_WIDTH = 280;

function reposition() {
  const el = rootRef.value;
  const trigger = props.triggerRef;
  if (!el || !trigger) return;

  // Clear prior writes so we measure the natural height and start clean when
  // direction/anchor changes between renders.
  for (const p of ['top', 'bottom', 'left', 'right', 'transform', 'max-height']) {
    el.style.removeProperty(p);
  }

  const rect = trigger.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;

  // Horizontal placement (viewport coords - the menu is position:fixed; never
  // add scrollX/Y or it lands off-screen on a scrolled page).
  if (props.anchor !== 'below-right') {
    let left = rect.left;
    if (left + MENU_MIN_WIDTH > vw) left = Math.max(0, vw - MENU_MIN_WIDTH - VIEWPORT_MARGIN);
    el.style.setProperty('left', `${left}px`);
  } else {
    // 'below-right': right-align to the icon inside the trigger button rather
    // than its wider bounding-box, so the menu sits under the visible glyph.
    const innerIcon = trigger.querySelector('nldd-icon, img, svg');
    const visualRight = innerIcon ? innerIcon.getBoundingClientRect().right : rect.right;
    const maxRight = Math.max(0, vw - MENU_MIN_WIDTH - VIEWPORT_MARGIN);
    el.style.setProperty('right', `${Math.min(vw - visualRight, maxRight)}px`);
  }

  // Vertical placement: keep the preferred direction unless the menu overflows
  // it and the other side has more room. offsetHeight is 0 under jsdom (no
  // layout), so tests keep the preferred direction and add no max-height.
  const menuHeight = el.offsetHeight;
  const spaceBelow = vh - rect.bottom - GAP - VIEWPORT_MARGIN;
  const spaceAbove = rect.top - GAP - VIEWPORT_MARGIN;
  const prefersDown = props.anchor !== 'above';
  const preferredSpace = prefersDown ? spaceBelow : spaceAbove;
  const otherSpace = prefersDown ? spaceAbove : spaceBelow;

  let openDown = prefersDown;
  if (menuHeight > preferredSpace && otherSpace > preferredSpace) {
    openDown = !prefersDown;
  }
  const available = openDown ? spaceBelow : spaceAbove;

  if (openDown) {
    el.style.setProperty('top', `${rect.bottom + GAP}px`);
  } else {
    // Anchor the menu's bottom edge to the trigger top via translateY(-100%).
    el.style.setProperty('top', `${rect.top - GAP}px`);
    el.style.setProperty('transform', 'translateY(-100%)');
  }
  // Too tall for either side: use the whole window and cover the trigger, so an
  // option only scrolls out of view when the window itself is too short.
  if (menuHeight > available) {
    const maxHeight = Math.max(0, vh - VIEWPORT_MARGIN * 2);
    const top = openDown ? vh - VIEWPORT_MARGIN - Math.min(menuHeight, maxHeight) : VIEWPORT_MARGIN;
    el.style.setProperty('top', `${top}px`);
    el.style.removeProperty('transform');
    el.style.setProperty('max-height', `${maxHeight}px`);
  }
}

// Reposition when the trigger/anchor/view changes; the viewport listeners are
// registered in onMounted (the fit depends on available space).
watch(() => props.triggerRef, () => nextTick(reposition));
watch(() => props.anchor, () => nextTick(reposition));
watch(showCustom, () => nextTick(reposition)); // preset<->custom changes height

// The capture-phase listener also sees the menu's own scroll, and reposition()
// clears max-height, which would snap a capped menu back to its top.
function onScroll(event: Event) {
  if (event.target instanceof Node && rootRef.value?.contains(event.target)) return;
  reposition();
}

// ---

function submitCustom() {
  now.value = Date.now();
  if (!combinedValue.value || tooSoon.value) return;
  const iso = new Date(combinedValue.value).toISOString();
  emit('select', iso);
}

// Keep focus inside the dialog across the preset<->custom swap. A control we
// just (un)mounted would otherwise drop focus to <body>, defeating the trap and
// the root-scoped Escape. Focus the dialog root (tabindex=-1), not a field, so
// the date field is not auto-highlighted as if it were the active control.
// Submitting is via the explicit button, so the fields need no Enter handler.
watch(showCustom, async () => {
  // The fields remount without the rejected text, so its error would be stale.
  timeError.value = '';
  dateError.value = '';
  now.value = Date.now();
  await nextTick();
  rootRef.value?.focus();
});

// Outside-click and Escape handling.
function onMouseDown(e: MouseEvent) {
  const target = e.target as Node;
  if (rootRef.value && rootRef.value.contains(target)) return;
  if (props.triggerRef && props.triggerRef.contains(target)) return;
  emit('close');
}

const OWN_ARROWS = 'input, select, textarea, nldd-radio-button-field, nldd-checkbox-field';

// Escape is handled on the popover root (not a document listener): two document
// listeners on the same node can't stopPropagation between each other, so a
// document-level handler would always also reach the modal's Escape and close it.
// On the root the event is stopped before it bubbles out. Escape in a field
// bubbles up to here (the fields carry no keydown handler of their own).
// preventDefault on top of that: the popover can sit inside the card modal's
// native <dialog>, whose close request ignores stopPropagation and is only
// cancelled by a cancelled keydown.
function onRootKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    e.preventDefault();
    e.stopPropagation();
    if (showCustom.value) {
      showCustom.value = false; // step back to the presets, don't close the popover
    } else {
      emit('close');
    }
    return;
  }
  // nldd-list moves between its own rows and cancels the key. What is left is
  // an arrow from elsewhere in the panel, which goes to the first or last row.
  if (showCustom.value || e.defaultPrevented) return;
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  // A form control owns its own arrow keys, and for a radio group they are the
  // only native way to move and select within it (Tab reaches the checked radio
  // and nothing else). Roving must not swallow them.
  if ((e.target as HTMLElement | null)?.closest(OWN_ARROWS)) return;
  const items = rootRef.value?.querySelectorAll<HTMLElement>('[data-menu-item]');
  if (!items?.length) return;
  e.preventDefault();
  items[e.key === 'ArrowDown' ? 0 : items.length - 1].focus();
}

// The NLDD controls render after mount, so the panel is still growing when it
// is first positioned.
const resizeObserver = new ResizeObserver(() => reposition());

onMounted(() => {
  reposition();
  if (rootRef.value) resizeObserver.observe(rootRef.value);
  window.addEventListener('resize', reposition);
  window.addEventListener('scroll', onScroll, true);
  document.addEventListener('mousedown', onMouseDown);
});

onBeforeUnmount(() => {
  resizeObserver.disconnect();
  window.removeEventListener('resize', reposition);
  window.removeEventListener('scroll', onScroll, true);
  document.removeEventListener('mousedown', onMouseDown);
});
</script>

<template>
  <Teleport :to="overlayHost">
    <div
      ref="rootRef"
      :class="$style.menu"
      role="dialog"
      aria-modal="true"
      :aria-label="dialogLabel"
      tabindex="-1"
      @click.stop
      @keydown="onRootKeydown"
    >
      <!-- Rendered in both views so a choice made here stays visible after
           stepping into "Zelf kiezen…". -->
      <template v-if="$slots.before">
        <div :class="$style.before">
          <slot name="before" />
        </div>
        <nldd-divider />
      </template>

      <div
        :class="[$style.group, groupLabel && $style.groupLabelled]"
        :role="groupLabel ? 'group' : undefined"
        :aria-labelledby="groupLabel ? groupHeadingId : undefined"
      >
        <p
          v-if="groupLabel"
          :id="groupHeadingId"
          :class="$style.heading"
        >
          {{ groupLabel }}
        </p>
        <div
          v-if="$slots['group-before']"
          :class="$style.groupBefore"
        >
          <slot name="group-before" />
        </div>

        <template v-if="!showCustom">
          <nldd-list
            :class="$style.presets"
            dividers="never"
            accessible-label="Tijdstippen"
          >
            <nldd-list-item
              v-for="p in presets"
              :key="p.key"
              button
              data-menu-item
              @click="emit('select', p.iso)"
            >
              <nldd-text-cell
                min-width="max-content"
                :text="p.label"
              />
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
              @click="clearAction.onClick()"
            >
              <nldd-text-cell
                color="critical"
                :text="clearAction.label"
              />
            </nldd-list-item>
          </nldd-list>
        </template>

        <div
          v-else
          :class="$style.custom"
        >
          <div :class="$style.fields">
            <div :class="$style.field">
              <span :class="$style.fieldLabel">Tijd</span>
              <!-- Unlabelled: it only wires the error in as a description. -->
              <nldd-form-field>
                <nldd-time-field
                  accessible-label="Tijd"
                  size="md"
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
            </div>
            <div :class="$style.field">
              <span :class="$style.fieldLabel">Datum</span>
              <!-- size=md for the 44px control height (sm is 34px, below the
                   target-size guidance). Its font comes from
                   --semantics-input-fields-md-text-font, which .field overrides
                   to keep the whole popover on NLDD's 16px tier. -->
              <nldd-form-field>
                <nldd-date-field
                  accessible-label="Datum"
                  size="md"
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
            </div>
          </div>
          <span
            v-if="showFarFutureNote"
            :class="$style.farFutureNote"
          >
            Dat is {{ customDays }} dagen vanaf nu. Zeker weten?
          </span>
          <div :class="$style.customActions">
            <nldd-button
              appearance="neutral-transparent"
              :text="'Terug'"
              @click="showCustom = false"
            />
            <nldd-button
              appearance="primary"
              :text="displaySubmitLabel"
              :disabled="!combinedValue || tooSoon"
              @click="submitCustom"
            />
          </div>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style module>
.menu {
  /* Teleported to <body> with coordinates computed in JS from the trigger's
   * bounding rect (viewport-relative). Needs position: fixed - without it the
   * element is static and the top/left/right writes are ignored, landing the
   * menu at the end of <body> (visually onderaan de pagina). */
  position: fixed;
  z-index: 1000;
  /* Frame as nldd-menu draws one: radius + shadow on the base surface, no
   * border. The hairline we used to add here is what made this popover read as
   * a different system than the menus next to it. */
  background: var(--semantics-surfaces-base-background-color);
  border-radius: var(--semantics-overlays-corner-radius);
  box-shadow: var(--semantics-overlays-box-shadow);
  /* Also on a phone: an nldd-list gives its parent no width of its own. */
  min-width: var(--primitives-area-280);
  max-width: calc(100vw - var(--primitives-space-16) * 2);
  display: flex;
  flex-direction: column;
  padding: var(--primitives-space-4);
  /* reposition() caps max-height to the available viewport space when the menu
   * would otherwise overflow; scroll the overflow instead of clipping it. */
  overflow-y: auto;
  overscroll-behavior: contain;
  /* The popover's 16px tier, through NLDD's own tokens. Not size=sm on the
     buttons: that also drops the row height from 44px to 34px. */
  --semantics-buttons-md-primary-text-font: var(--semantics-buttons-sm-primary-text-font);
  --primitives-font-body-md-regular-snug: var(--primitives-font-body-sm-regular-snug);
  --primitives-font-body-md-regular-tight: var(--primitives-font-body-sm-regular-tight);
}

/* NLDD's radio button and checkbox have no size attribute and are drawn for
   18px text. One step down for this tier: the box, the check mark and the dot. */
.before,
.groupBefore {
  --semantics-controls-xs-min-size: 20px;
  --primitives-space-24: 20px;
  --primitives-space-20: 16px;
}

@media (max-width: 480px) {
  .menu {
    max-width: calc(100vw - var(--primitives-space-12) * 2);
  }
}

.group {
  display: flex;
  flex-direction: column;
}

/* No gap: the rows carry their own padding. The blocks above them supply their
   own spacing instead. */
.groupLabelled > .heading,
.groupLabelled > .groupBefore {
  margin-bottom: var(--primitives-space-8);
}

.heading,
.groupBefore,
.presets {
  padding: 0 var(--primitives-space-16);
}

.heading {
  margin: 0;
  color: var(--semantics-content-secondary-color);
  font-size: var(--primitives-font-size-70);
}

.custom {
  display: flex;
  flex-direction: column;
  gap: var(--primitives-space-8);
  /* Vertical padding only: .fields and .customActions set their own inset. */
  padding: var(--primitives-space-8) 0;
  min-width: var(--primitives-area-280);
}

.custom > .farFutureNote {
  margin-left: var(--primitives-space-16);
  margin-right: var(--primitives-space-16);
}

.fields {
  display: flex;
  flex-direction: column;
  gap: var(--primitives-space-8);
  padding: 0 var(--primitives-space-16);
}

.field {
  display: grid;
  /* max-content so a longer label cannot be clipped by the fixed track. */
  grid-template-columns: minmax(60px, max-content) 1fr;
  /* Not center: keeps the label on the input's line when an error wraps below. */
  align-items: baseline;
  gap: var(--primitives-space-8);
  /* Steer nldd-date-field's text to the popover's 16px tier via NLDD's own
     public token, instead of dropping it to size=sm and losing 12px of
     control height. Scoped here, so other md input fields are untouched. */
  --semantics-input-fields-md-text-font: var(--primitives-font-body-sm-regular-flat);
}

.fieldLabel {
  font-size: var(--primitives-font-size-90);
  color: var(--semantics-content-color);
}

.customActions {
  display: flex;
  justify-content: space-between;
  gap: var(--primitives-space-8);
  margin-top: var(--primitives-space-4);
  /* Puts the submit button on the right edge of .fields above it. */
  padding: 0 var(--primitives-space-16) 0 0;
}

.farFutureNote {
  font-size: var(--primitives-font-size-70);
  color: var(--semantics-content-secondary-color);
}

.before {
  padding: var(--primitives-space-8) var(--primitives-space-16) var(--primitives-space-4);
}

.before + nldd-divider {
  margin-bottom: var(--primitives-space-8);
}

</style>
