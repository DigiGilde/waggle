<!--
  Shared popover-shell for time-pickers. Consumed by:
    - BubbleMenuButton (snooze / bubble-up): preset list + "Pop!" clear-action
    - SchedulePopover (scheduled-send): preset list + abort-on-thread-change
      checkbox + "Annuleer planning" clear-action

  Shape: a list of presets, an optional "extra" slot under the presets (the
  abort-on-change checkbox lives there), an optional clear-action with custom
  label ("Pop!" vs "Annuleer planning"), and a "Zelf kiezen..." path that
  swaps in two inputs: a `time` and a `date`. Split because the combined
  `datetime-local` widget hides the popover's submit button while open and
  leaves users without an obvious confirm-affordance after picking a date.

  Anchoring: 'above' (snooze, bottom-of-card) or 'below-right' (scheduled-
  send dropdown anchored to the chevron).

  Rendering: the menu is Teleported to <body> so it escapes any overflow:hidden
  ancestor (notably NLDD card's inner shadow-DOM clip). It is position:fixed and
  anchored to the triggerRef's getBoundingClientRect (viewport coords); no scroll
  offset is added, so it stays anchored even when the page is scrolled.
-->
<script setup lang="ts">
import { computed, ref, watch, onMounted, onBeforeUnmount, nextTick, useId } from 'vue';

import { useFocusTrap } from '../../composables/useFocusTrap';
import { toLocalDatetimeInput, type TimePreset } from '../../lib/scheduledTime';

export interface TimePresetPickerProps {
  presets: TimePreset[];
  /** Anchor position for the popover. */
  anchor?: 'above' | 'below-right';
  /** Custom-input default when "Zelf kiezen..." is opened. Defaults to tomorrow 08:00. */
  customDefault?: Date;
  /** Min ISO for the custom input (defaults to now). */
  minDate?: Date;
  /** Bottom-of-list clear action (e.g. "Pop!" / "Annuleer planning"). */
  clearAction?: { label: string; onClick: () => void };
  /** Label of the primary submit button on the custom path. */
  submitLabel?: string;
  /** Label for the "Zelf kiezen..." entry. */
  pickCustomLabel?: string;
  /** Trigger element to exclude from outside-click detection. */
  triggerRef?: HTMLElement | null;
}

const FAR_FUTURE_THRESHOLD_DAYS = 60;
const DEFAULT_TIME = '08:00';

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

// The popover is Teleported to <body>, outside any modal's focus trap, so it
// gets its own: focus enters the dialog on open and returns to the trigger on
// close. This is what makes the plan-button keyboard-reachable (WCAG 2.1.1).
useFocusTrap(rootRef);

const timeId = useId ? useId() : 'tpp-time';
const dateLabelId = useId ? useId() : 'tpp-date-label';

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

const minDateString = computed(() =>
  splitLocalDatetime(props.minDate ?? new Date()).date,
);

// --- Teleport positioning ---
// The menu is rendered in <body> via <Teleport> to escape overflow:hidden on
// NLDD card's inner shadow-DOM. We compute fixed-position coords from the
// trigger's bounding rect and fit the menu in the viewport: open in the
// anchor's preferred direction, flip to the side with more room when the menu
// would overflow, and cap the height with an internal scroll as a last resort
// (so a menu opened near the bottom edge stays fully reachable).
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
  if (props.anchor === 'above') {
    let left = rect.left;
    if (left + MENU_MIN_WIDTH > vw) left = Math.max(0, vw - MENU_MIN_WIDTH - VIEWPORT_MARGIN);
    el.style.setProperty('left', `${left}px`);
  } else {
    // 'below-right': right-align to the icon inside the trigger button rather
    // than its wider bounding-box, so the menu sits under the visible glyph.
    const innerIcon = trigger.querySelector('nldd-icon, img, svg');
    const visualRight = innerIcon ? innerIcon.getBoundingClientRect().right : rect.right;
    el.style.setProperty('right', `${vw - visualRight}px`);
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
  if (menuHeight > available) {
    el.style.setProperty('max-height', `${Math.max(0, available)}px`);
  }
}

// Reposition when the trigger/anchor/view changes; the viewport listeners are
// registered in onMounted (the fit depends on available space).
watch(() => props.triggerRef, () => nextTick(reposition));
watch(() => props.anchor, () => nextTick(reposition));
watch(showCustom, () => nextTick(reposition)); // preset<->custom changes height

// ---

function submitCustom() {
  if (!combinedValue.value) return;
  const iso = new Date(combinedValue.value).toISOString();
  emit('select', iso);
}

// Keep focus inside the dialog across the preset<->custom swap. A control we
// just (un)mounted would otherwise drop focus to <body>, defeating the trap and
// the root-scoped Escape. Focus the dialog root (tabindex=-1), not a field, so
// the date field is not auto-highlighted as if it were the active control.
// Submitting is via the explicit button, so the fields need no Enter handler.
watch(showCustom, async () => {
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

// Escape is handled on the popover root (not a document listener): two document
// listeners on the same node can't stopPropagation between each other, so a
// document-level handler would always also reach the modal's Escape and close it.
// On the root the event is stopped before it bubbles out. Escape in a field
// bubbles up to here (the fields carry no keydown handler of their own).
function onRootKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    e.stopPropagation();
    if (showCustom.value) {
      showCustom.value = false; // step back to the presets, don't close the popover
    } else {
      emit('close');
    }
    return;
  }
  // Roving arrow-key navigation over the preset list (Tab keeps working too).
  // The custom view is a form, not a list, so it is left to native Tab order.
  if (showCustom.value) return;
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  const items = Array.from(rootRef.value?.querySelectorAll<HTMLElement>('[data-menu-item]') ?? []);
  if (items.length === 0) return;
  e.preventDefault();
  const current = items.indexOf(document.activeElement as HTMLElement);
  const delta = e.key === 'ArrowDown' ? 1 : -1;
  const next =
    current === -1
      ? delta === 1
        ? 0
        : items.length - 1
      : (current + delta + items.length) % items.length;
  items[next].focus();
}

onMounted(() => {
  reposition();
  window.addEventListener('resize', reposition);
  window.addEventListener('scroll', reposition, true);
  document.addEventListener('mousedown', onMouseDown);
});

onBeforeUnmount(() => {
  window.removeEventListener('resize', reposition);
  window.removeEventListener('scroll', reposition, true);
  document.removeEventListener('mousedown', onMouseDown);
});
</script>

<template>
  <Teleport to="body">
    <div
      ref="rootRef"
      :class="$style.menu"
      role="dialog"
      aria-label="Plannen"
      tabindex="-1"
      @click.stop
      @keydown="onRootKeydown"
    >
      <template v-if="!showCustom">
        <button
          v-for="p in presets"
          :key="p.key"
          type="button"
          data-menu-item
          :class="$style.item"
          @click="emit('select', p.iso)"
        >
          {{ p.label }}
        </button>
        <button
          type="button"
          data-menu-item
          :class="$style.item"
          @click="showCustom = true"
        >
          {{ pickCustomLabel }}
        </button>
        <div v-if="$slots.extra" :class="$style.extra">
          <slot name="extra" />
        </div>
        <button
          v-if="clearAction"
          type="button"
          data-menu-item
          :class="[$style.item, $style.itemDanger]"
          @click="clearAction.onClick()"
        >
          {{ clearAction.label }}
        </button>
      </template>

      <div v-else :class="$style.custom">
        <div :class="$style.fields">
          <div :class="$style.field">
            <label :for="timeId" :class="$style.fieldLabel">Tijd</label>
            <input
              :id="timeId"
              type="time"
              :class="$style.fieldInput"
              :value="customTime"
              @change="(e) => customTime = (e.target as HTMLInputElement).value"
            />
          </div>
          <div :class="$style.field">
            <label :id="dateLabelId" :class="$style.fieldLabel">Datum</label>
            <!-- size=md for the 44px control height (sm is 32px, below the
                 target-size guidance). Its font comes from
                 --semantics-input-fields-md-text-font, which .field overrides
                 to keep the whole popover on NLDD's 16px tier. -->
            <nldd-date-field
              accessible-label="Datum"
              size="md"
              width="full"
              :value="customDate"
              :min="minDateString"
              @change="(e: CustomEvent<{ value: string }>) => customDate = e.detail.value"
            >
              <nldd-date-picker slot="picker" week-numbers />
            </nldd-date-field>
          </div>
        </div>
        <span v-if="showFarFutureNote" :class="$style.farFutureNote">
          Dat is {{ customDays }} dagen vanaf nu. Zeker weten?
        </span>
        <div v-if="$slots.extra" :class="$style.extra">
          <slot name="extra" />
        </div>
        <div :class="$style.customActions">
          <button type="button" :class="$style.item" @click="showCustom = false">Terug</button>
          <button
            type="button"
            :class="[$style.item, $style.itemPrimary]"
            :disabled="!combinedValue"
            @click="submitCustom"
          >
            {{ displaySubmitLabel }}
          </button>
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
  background: var(--semantics-surfaces-base-background-color);
  border: 1px solid var(--semantics-dividers-color);
  border-radius: var(--semantics-overlays-corner-radius);
  box-shadow: var(--semantics-overlays-box-shadow);
  min-width: 280px;
  max-width: calc(100vw - var(--primitives-space-16) * 2);
  display: flex;
  flex-direction: column;
  padding: var(--primitives-space-4);
  /* reposition() caps max-height to the available viewport space when the menu
   * would otherwise overflow; scroll the overflow instead of clipping it. */
  overflow-y: auto;
  overscroll-behavior: contain;
}

@media (max-width: 480px) {
  .menu {
    min-width: 0;
    max-width: calc(100vw - var(--primitives-space-12) * 2);
  }
}

.item {
  background: transparent;
  border: 0;
  text-align: left;
  padding: var(--primitives-space-8) var(--primitives-space-12);
  cursor: pointer;
  color: var(--semantics-content-color);
  font-size: var(--primitives-font-size-90);
  border-radius: var(--primitives-corner-radius-xs);
}
.item:hover:not(:disabled) { background: var(--semantics-buttons-neutral-tinted-background-color); }
.item:disabled { opacity: 0.5; cursor: not-allowed; }

.itemDanger {
  color: var(--semantics-content-critical-color);
  border-top: 1px solid var(--semantics-dividers-color);
  margin-top: var(--primitives-space-4);
  padding-top: var(--primitives-space-8);
}

.itemPrimary {
  background: var(--semantics-links-color);
  color: var(--color-primary-fg);
}
.itemPrimary:hover:not(:disabled) {
  background: var(--semantics-links-color);
  filter: brightness(0.95);
}

.custom {
  display: flex;
  flex-direction: column;
  gap: var(--primitives-space-8);
  /* Vertical padding only - horizontal padding is applied per-child so the
     customActions row can align its buttons left-flush with the preset
     .item buttons (Terug should sit at the same left edge as Inplannen,
     not indented by the wrapper). */
  padding: var(--primitives-space-8) 0;
  min-width: 260px;
}

.custom > .farFutureNote {
  margin-left: var(--primitives-space-12);
  margin-right: var(--primitives-space-12);
}

.fields {
  display: flex;
  flex-direction: column;
  gap: var(--primitives-space-8);
  padding: 0 var(--primitives-space-12);
}

.field {
  display: grid;
  /* max-content so a longer label cannot be clipped by the fixed track. */
  grid-template-columns: minmax(60px, max-content) 1fr;
  align-items: center;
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

.fieldInput {
  padding: var(--primitives-space-8) var(--primitives-space-12);
  /* Same border AND corner radius as nldd-date-field next to it. The radius
     was --radius-md (6px) against the field's 8px, so the two boxes did not
     line up. NLDD has no time-field, so this chrome is copied by hand. */
  border: var(--semantics-input-fields-border);
  border-radius: var(--semantics-controls-md-corner-radius);
  background: var(--semantics-surfaces-base-background-color);
  color: var(--semantics-content-color);
  /* Match nldd-date-field next to it: same 16px tier, same 44px control box. */
  font-size: var(--primitives-font-size-90);
  font-family: var(--font-sans);
  min-height: var(--semantics-controls-md-min-size);
  width: 100%;
  box-sizing: border-box;
}
.fieldInput:focus {
  outline: var(--semantics-focus-ring-outline);
  outline-offset: var(--semantics-focus-ring-outline-offset);
}

@media (max-width: 480px) {
  .custom { min-width: 0; }
}

.customActions {
  display: flex;
  justify-content: space-between;
  gap: var(--primitives-space-8);
  margin-top: var(--primitives-space-4);
}

.farFutureNote {
  font-size: var(--primitives-font-size-70);
  color: var(--semantics-content-secondary-color);
}

.extra {
  border-top: 1px solid var(--semantics-dividers-color);
  padding: var(--primitives-space-8) var(--primitives-space-12);
  margin-top: var(--primitives-space-4);
}
</style>
