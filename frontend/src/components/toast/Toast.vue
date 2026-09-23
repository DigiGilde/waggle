<script setup lang="ts">
import { computed, onUnmounted, useTemplateRef, watchEffect } from 'vue';

import type { ToastSpec } from './useToast';

const props = defineProps<{
  toast: ToastSpec;
  onDismiss: (id: string) => void;
}>();

// CSS variable drives the countdown-bar animation duration.
// Set via setProperty to comply with strict CSP (style-src 'none').
const toastRef = useTemplateRef<HTMLDivElement>('toastRef');
const countdownRef = useTemplateRef<HTMLDivElement>('countdownRef');

let timerId: ReturnType<typeof window.setTimeout> | undefined;
// setTimeout has no native pause, so the remaining time is tracked by hand:
// on pause, subtract the elapsed time; on resume, schedule a new timer for
// what's left (WCAG 2.2.1 - a hovered or focused toast must not vanish).
let remainingMs = 0;
let startedAt = 0;
let toastPaused = false;

function armTimer(ms: number): void {
  clearTimeout(timerId);
  remainingMs = ms;
  startedAt = Date.now();
  timerId = window.setTimeout(() => props.onDismiss(props.toast.id), ms);
}

// watchEffect re-runs whenever toast.durationMs changes, clearing the
// previous timer first - matching the React useEffect([durationMs]) pattern.
watchEffect(() => {
  toastPaused = false;
  const { durationMs } = props.toast;
  if (durationMs && durationMs > 0) {
    armTimer(durationMs);
  } else {
    clearTimeout(timerId);
    timerId = undefined;
  }
});

function pause(): void {
  if (toastPaused || timerId === undefined) return;
  toastPaused = true;
  clearTimeout(timerId);
  timerId = undefined;
  remainingMs -= Date.now() - startedAt;
}

function resume(): void {
  if (!toastPaused) return;
  toastPaused = false;
  if (remainingMs > 0) {
    armTimer(remainingMs);
  } else {
    props.onDismiss(props.toast.id);
  }
}

// focusout fires on every focus move within the toast too; only resume once
// focus actually leaves it (relatedTarget outside, or nowhere - Escape/blur).
function handleFocusOut(e: FocusEvent): void {
  const next = e.relatedTarget as Node | null;
  if (!next || !toastRef.value?.contains(next)) resume();
}

onUnmounted(() => clearTimeout(timerId));

function handleAction() {
  clearTimeout(timerId);
  timerId = undefined;
  props.toast.onAction?.();
  props.onDismiss(props.toast.id);
}

function handleDismiss() {
  clearTimeout(timerId);
  timerId = undefined;
  props.onDismiss(props.toast.id);
}

watchEffect(() => {
  // Reading props.toast (not just its fields) ties this to the same
  // dependency the id-reuse case relies on: a status toast keeps its id, so
  // a replacement is a new object for the same slot, not a new mount.
  const current = props.toast;
  const el = toastRef.value;
  if (el) {
    if (current.durationMs && current.durationMs > 0) {
      el.style.setProperty('--toast-duration', `${current.durationMs}ms`);
    } else {
      el.style.removeProperty('--toast-duration');
    }
  }
  const fill = countdownRef.value;
  if (fill) {
    // The countdown bar reuses this DOM node across replacements (fixed
    // toast id), so the shrink keyframe animation needs an explicit restart
    // or it stays wherever it was mid-flight.
    fill.style.animation = 'none';
    void fill.offsetWidth;
    fill.style.animation = '';
  }
});

// Map toast variant to an NLDD-icon name shown inline next to the message.
const VARIANT_ICON: Record<NonNullable<ToastSpec['variant']>, string> = {
  success: 'success',
  error: 'error',
  warning: 'warning',
  info: 'info',
};

const variantIcon = computed<string | null>(() =>
  props.toast.variant ? VARIANT_ICON[props.toast.variant] : null,
);
</script>

<template>
  <div
    ref="toastRef"
    :class="[$style.toast, toast.variant && $style[`variant-${toast.variant}`]]"
    role="status"
    aria-live="polite"
    @mouseenter="pause"
    @mouseleave="resume"
    @focusin="pause"
    @focusout="handleFocusOut"
  >
    <div :class="$style.body">
      <nldd-icon
        v-if="variantIcon"
        :name="variantIcon"
        size="16"
        :class="$style.icon"
        aria-hidden="true"
      />
      <span :class="$style.message">{{ toast.message }}</span>
      <div :class="$style.actions">
        <nldd-button
          v-if="toast.actionLabel && toast.onAction"
          variant="secondary"
          size="sm"
          :text="toast.actionLabel"
          @click="handleAction"
        />
        <nldd-icon-button
          variant="neutral-transparent"
          size="sm"
          icon="dismiss"
          text="Sluit melding"
          @click="handleDismiss"
        />
      </div>
    </div>
    <div
      v-if="toast.durationMs && toast.durationMs > 0"
      :class="$style.countdown"
      aria-hidden="true"
    >
      <div
        ref="countdownRef"
        :class="$style.countdownFill"
      />
    </div>
  </div>
</template>

<style module>
.toast {
  pointer-events: auto;
  background: var(--semantics-surfaces-base-background-color);
  color: var(--semantics-content-color);
  border: 1px solid var(--semantics-dividers-color);
  border-radius: var(--semantics-overlays-corner-radius);
  box-shadow: var(--semantics-overlays-box-shadow);
  /* Not a fixed width: the action row is flex-shrink:0, so at exactly 360px a
   * message needing 158px in the 155px left over wrapped to two lines. Grow
   * instead, with 360px as the floor so a stack of toasts stays aligned. */
  min-width: 360px;
  max-width: min(100%, 30rem);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  font-size: var(--primitives-font-size-80);
}

/* Variant accent colors: 4px stripe on the left + matching inline-icon
 * color so the visual signal carries across both edges of the toast. */
.variant-success { border-left: 4px solid var(--color-success); }
.variant-error   { border-left: 4px solid var(--semantics-content-critical-color); }
.variant-warning { border-left: 4px solid var(--color-warning); }
.variant-info    { border-left: 4px solid var(--semantics-links-color); }

.variant-success .icon { color: var(--color-success); }
.variant-error   .icon { color: var(--semantics-content-critical-color); }
.variant-warning .icon { color: var(--color-warning); }
.variant-info    .icon { color: var(--semantics-links-color); }

.body {
  display: flex;
  align-items: center;
  gap: var(--primitives-space-8);
  padding: var(--primitives-space-12);
}

.icon {
  flex-shrink: 0;
  color: var(--semantics-content-secondary-color);
}

.message {
  flex: 1;
  min-width: 0;
  color: var(--semantics-content-color);
  font-size: var(--primitives-font-size-90);
  font-weight: var(--primitives-font-weight-body-medium);
  line-height: var(--primitives-line-height-tight);
  word-wrap: break-word;
}

.actions {
  display: flex;
  align-items: center;
  gap: var(--primitives-space-4);
  flex-shrink: 0;
}

/* Countdown bar - shrinks from 100% to 0% over durationMs. The animation is
 * keyframe-driven so Vue doesn't need to tick state every frame. */
.countdown {
  height: 3px;
  background: var(--semantics-buttons-neutral-tinted-background-color);
  position: relative;
  overflow: hidden;
}

.countdownFill {
  position: absolute;
  inset: 0 0 0 0;
  background: var(--semantics-links-color);
  transform-origin: left center;
  animation: shrink linear forwards;
  animation-duration: var(--toast-duration, 10000ms);
}

/* Visual half of the pause: freezes the bar wherever it is. The JS timer is
   paused separately, on the same hover/focus-within condition. */
.toast:hover .countdownFill,
.toast:focus-within .countdownFill {
  animation-play-state: paused;
}

@keyframes shrink {
  from { transform: scaleX(1); }
  to { transform: scaleX(0); }
}

@media (prefers-reduced-motion: reduce) {
  .countdownFill {
    animation: none;
    /* Keep the bar visible at full width for non-animated users; the toast
     * still auto-dismisses via the JS timer. */
    transform: scaleX(1);
  }
}
</style>
