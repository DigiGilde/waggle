<script setup lang="ts">
import { computed, ref, watch } from 'vue';

type Placement = 'auto' | 'top' | 'bottom' | 'left' | 'right';

defineOptions({ name: 'Hint' });

const props = withDefaults(
  defineProps<{
    active: boolean;
    text: string;
    supportingText?: string;
    placement?: Placement;
  }>(),
  { placement: 'auto' },
);

const emit = defineEmits<{ close: [reason: string] }>();

const host = ref<HTMLElement | null>(null);

// NLDD exposes no ::part, so a \n in text/supporting-text only breaks if we style
// inside its shadow root. Scope it to the paragraphs: white-space on the host
// inherits into NLDD's whole template and turns its indentation into blank lines.
const CALLOUT_CSS = '[role="dialog"] p, [role="region"] p { white-space: pre-line; }';

function styleCallout() {
  const el = host.value;
  if (!el) return;

  const root = el.shadowRoot;
  if (!root || root.querySelector('style[data-hint]')) return;
  const style = document.createElement('style');
  style.dataset.hint = '';
  style.textContent = CALLOUT_CSS;
  root.append(style);
}

const FOLD_MARGIN = 24;

// Flipping to the other side is the last resort when the callout hangs out of the
// viewport and scrolling cannot fix it - inside the card modal there is often nothing
// left to scroll at all.
const flipped = ref(false);
const placement = computed<Placement>(() => {
  if (!flipped.value) return props.placement;
  return props.placement === 'top' ? 'bottom' : 'top';
});

function overflow(el: Element): number {
  const { top, bottom } = el.getBoundingClientRect();
  if (bottom > window.innerHeight - FOLD_MARGIN) return bottom - (window.innerHeight - FOLD_MARGIN);
  if (top < FOLD_MARGIN) return top - FOLD_MARGIN;
  return 0;
}

function scroller(from: Element): Element | null {
  for (let el = from.parentElement; el; el = el.parentElement) {
    const { overflowY } = getComputedStyle(el);
    if (/(auto|scroll)/.test(overflowY) && el.scrollHeight > el.clientHeight + 2) return el;
  }
  return null;
}

// Try the flip once, and only keep it if it actually helped: flipping 'auto' can just
// as easily push the callout clean out of the document.
let flipTried = false;

function tryFlip(callout: Element, before: number) {
  if (flipTried) return;
  flipTried = true;
  flipped.value = true;
  setTimeout(() => {
    if (Math.abs(overflow(callout)) >= before) flipped.value = false;
  }, 300);
}

// The callout is a top-layer popover, so it has no scrollable ancestor and
// scrollIntoView on it does nothing. Scroll the anchor, let Floating UI drag the
// callout along, then correct the remainder.
function reveal(callout: Element) {
  const el = host.value;
  if (!el || !overflow(callout)) return;

  el.scrollIntoView({ block: 'center' });
  setTimeout(() => {
    const rest = overflow(callout);
    if (rest) (scroller(el) ?? window).scrollBy({ top: rest });

    setTimeout(() => {
      const left = Math.abs(overflow(callout));
      if (left) tryFlip(callout, left);
    }, 150);
  }, 100);
}

// NLDD reveals the callout 200ms after activation, so wait that out before measuring.
watch(
  () => props.active,
  (active) => {
    if (!active) {
      flipped.value = false;
      flipTried = false;
      return;
    }
    styleCallout();
    setTimeout(() => {
      styleCallout();
      const callout = host.value?.shadowRoot?.querySelector('[role="dialog"], [role="region"]');
      if (!callout) return;

      // Above the document top: unreachable by scrolling, so flip straight away.
      const { top } = callout.getBoundingClientRect();
      if (top + window.scrollY < FOLD_MARGIN && props.placement === 'top') {
        flipTried = true;
        flipped.value = true;
        return;
      }
      reveal(callout);
    }, 250);
  },
  { immediate: true },
);

// NLDD fires nldd-close with detail.reason: 'completed' | 'dismissed' | 'ignored'.
// It bubbles and hints nest (section > row > card actions), so only handle our own:
// events from inside our callout retarget to the host, nested and slotted ones don't.
function onClose(e: Event) {
  if (e.target !== e.currentTarget) return;
  // A closed callout also fires this, and a card list mounts one hint per row:
  // one click produced dozens of these and a tour consumer counted every one.
  if (!props.active) return;
  const reason = (e as CustomEvent<{ reason?: string }>).detail?.reason ?? 'dismissed';
  emit('close', reason);
}

// The callout renders in the top layer but stays a DOM descendant of the control it
// points at; without this, dismissing the card-actions hint also opens the card.
function onClick(e: MouseEvent) {
  if (e.target === e.currentTarget) e.stopPropagation();
}
</script>

<template>
  <nldd-just-in-time-education
    ref="host"
    :active="active"
    :text="text"
    :supporting-text="supportingText"
    :placement="placement"
    dismissable
    @nldd-close="onClose"
    @click="onClick"
  >
    <slot />
  </nldd-just-in-time-education>
</template>
