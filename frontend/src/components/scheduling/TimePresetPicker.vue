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
import { computed, ref, watch, watchEffect, onMounted, onBeforeUnmount, nextTick, useId } from 'vue';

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

const rootRef = ref<HTMLDivElement | null>(null);
const customDateRef = ref<HTMLInputElement | null>(null);

const timeId = useId ? useId() : 'tpp-time';
const dateId = useId ? useId() : 'tpp-date';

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
// trigger's bounding rect so the menu visually anchors to its trigger button.

interface MenuPos {
  top?: number;
  bottom?: number;
  left?: number;
  right?: number;
}

const menuPos = ref<MenuPos>({});

function computePos() {
  const trigger = props.triggerRef;
  if (!trigger) return;
  const rect = trigger.getBoundingClientRect();
  const GAP = 4; // pixels between trigger and menu edge
  const MENU_MIN_WIDTH = 280;
  const vw = window.innerWidth;

  if (props.anchor === 'above') {
    // Menu opens upward, left-aligned with the trigger. The menu is
    // position:fixed, so coordinates are viewport-relative — same as
    // getBoundingClientRect. Do NOT add window.scrollX/Y or the menu lands
    // off-screen whenever the page is scrolled (e.g. a long card in the modal).
    let left = rect.left;
    // Clamp right edge within viewport.
    if (left + MENU_MIN_WIDTH > vw) {
      left = Math.max(0, vw - MENU_MIN_WIDTH - 8);
    }
    menuPos.value = {
      top: rect.top - GAP, // will be converted to bottom via CSS
      left,
    };
  } else {
    // 'below-right': menu opens downward, right-aligned with the trigger's
    // VISUAL right edge (the icon inside the button) rather than the button's
    // bounding-box. An icon-button is typically wider than the icon itself
    // (28px button, ~18px centered icon = ~5px gap on each side), so aligning
    // to the button-box makes the menu look offset to the right of the icon.
    const innerIcon = trigger.querySelector('nldd-icon, img, svg');
    const visualRight = innerIcon
      ? innerIcon.getBoundingClientRect().right
      : rect.right;
    const right = vw - visualRight;
    menuPos.value = {
      top: rect.bottom + GAP,
      right,
    };
  }
}

// Recompute position whenever the trigger or anchor changes, and on scroll/resize.
watch(() => props.triggerRef, computePos, { immediate: true });
watch(() => props.anchor, computePos);

// Apply positioning to menu via DOM API (CSP-strict: setProperty bypasses
// style-src 'self', whereas :style="{...}" produces inline style attribute).
function applyMenuStyle(pos: MenuPos, anchor: typeof props.anchor) {
  const el = rootRef.value;
  if (!el) return;
  // Reset all positioning properties first to clear stale values when
  // direction or anchor changes between renders.
  el.style.removeProperty('top');
  el.style.removeProperty('bottom');
  el.style.removeProperty('left');
  el.style.removeProperty('right');
  el.style.removeProperty('transform');
  el.style.setProperty('top', `${pos.top}px`);
  if (anchor === 'above') {
    // Translate the menu upward by its own height so its bottom edge aligns
    // with the trigger's top edge (minus gap).
    el.style.setProperty('left', `${pos.left}px`);
    el.style.setProperty('transform', 'translateY(-100%)');
  } else {
    if (pos.right !== undefined) {
      el.style.setProperty('right', `${pos.right}px`);
    } else if (pos.left !== undefined) {
      el.style.setProperty('left', `${pos.left}px`);
    }
  }
}

watchEffect(() => {
  applyMenuStyle(menuPos.value, props.anchor);
});

// ---

function submitCustom() {
  if (!combinedValue.value) return;
  const iso = new Date(combinedValue.value).toISOString();
  emit('select', iso);
}

function onInputKey(e: KeyboardEvent) {
  if (e.key === 'Enter') {
    e.preventDefault();
    submitCustom();
  } else if (e.key === 'Escape') {
    e.preventDefault();
    e.stopPropagation();
    showCustom.value = false;
  }
}

// Focus the date input when custom view opens.
watch(showCustom, async (val) => {
  if (val) {
    await nextTick();
    customDateRef.value?.focus();
  }
});

// Outside-click and Escape handling.
function onMouseDown(e: MouseEvent) {
  const target = e.target as Node;
  if (rootRef.value && rootRef.value.contains(target)) return;
  if (props.triggerRef && props.triggerRef.contains(target)) return;
  emit('close');
}

function onKeyDown(e: KeyboardEvent) {
  // Esc-in-input is handled by onInputKey; here only Esc in presets-view closes.
  if (e.key === 'Escape' && !showCustom.value) emit('close');
}

onMounted(() => {
  computePos();
  document.addEventListener('mousedown', onMouseDown);
  document.addEventListener('keydown', onKeyDown);
});

onBeforeUnmount(() => {
  document.removeEventListener('mousedown', onMouseDown);
  document.removeEventListener('keydown', onKeyDown);
});
</script>

<template>
  <Teleport to="body">
    <div
      ref="rootRef"
      :class="$style.menu"
      role="menu"
      @click.stop
    >
      <template v-if="!showCustom">
        <button
          v-for="p in presets"
          :key="p.key"
          type="button"
          :class="$style.item"
          @click="emit('select', p.iso)"
        >
          {{ p.label }}
        </button>
        <button
          type="button"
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
              aria-keyshortcuts="Enter Escape"
              type="time"
              :class="$style.fieldInput"
              :value="customTime"
              @change="(e) => customTime = (e.target as HTMLInputElement).value"
              @keydown="onInputKey"
            />
          </div>
          <div :class="$style.field">
            <label :for="dateId" :class="$style.fieldLabel">Datum</label>
            <input
              ref="customDateRef"
              :id="dateId"
              aria-keyshortcuts="Enter Escape"
              type="date"
              :class="$style.fieldInput"
              :value="customDate"
              :min="minDateString"
              @change="(e) => customDate = (e.target as HTMLInputElement).value"
              @keydown="onInputKey"
            />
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
  border-radius: var(--radius-md);
  box-shadow: var(--shadow-lg);
  min-width: 280px;
  max-width: calc(100vw - var(--space-4) * 2);
  display: flex;
  flex-direction: column;
  padding: var(--space-1);
}

@media (max-width: 480px) {
  .menu {
    min-width: 0;
    max-width: calc(100vw - var(--space-3) * 2);
  }
}

.item {
  background: transparent;
  border: 0;
  text-align: left;
  padding: var(--space-2) var(--space-3);
  cursor: pointer;
  color: var(--semantics-content-color);
  font-size: var(--text-sm);
  border-radius: var(--radius-sm);
}
.item:hover:not(:disabled) { background: var(--semantics-buttons-neutral-tinted-background-color); }
.item:disabled { opacity: 0.5; cursor: not-allowed; }

.itemDanger {
  color: var(--semantics-content-error-color);
  border-top: 1px solid var(--semantics-dividers-color);
  margin-top: var(--space-1);
  padding-top: var(--space-2);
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
  gap: var(--space-2);
  /* Vertical padding only - horizontal padding is applied per-child so the
     customActions row can align its buttons left-flush with the preset
     .item buttons (Terug should sit at the same left edge as Inplannen,
     not indented by the wrapper). */
  padding: var(--space-2) 0;
  min-width: 260px;
}

.custom > .farFutureNote {
  margin-left: var(--space-3);
  margin-right: var(--space-3);
}

.fields {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  padding: 0 var(--space-3);
}

.field {
  display: grid;
  grid-template-columns: 60px 1fr;
  align-items: center;
  gap: var(--space-2);
}

.fieldLabel {
  font-size: var(--text-sm);
  color: var(--semantics-content-color);
}

.fieldInput {
  padding: var(--space-2) var(--space-3);
  border: 1px solid var(--semantics-dividers-color);
  border-radius: var(--radius-md);
  background: var(--semantics-surfaces-base-background-color);
  color: var(--semantics-content-color);
  font-size: var(--text-sm);
  font-family: var(--font-sans);
  width: 100%;
  box-sizing: border-box;
}
.fieldInput:focus { border-color: var(--semantics-links-color); outline: none; }

@media (max-width: 480px) {
  .custom { min-width: 0; }
}

.customActions {
  display: flex;
  justify-content: space-between;
  gap: var(--space-2);
  margin-top: var(--space-1);
}

.farFutureNote {
  font-size: var(--text-xs);
  color: var(--semantics-content-secondary-color);
}

.extra {
  border-top: 1px solid var(--semantics-dividers-color);
  padding: var(--space-2) var(--space-3);
  margin-top: var(--space-1);
}
</style>
