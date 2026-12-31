<script setup lang="ts">
import { computed, ref, watch } from 'vue';

import { pageScroller } from '../../lib/scrollport';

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

const FOLD_MARGIN = 24;

// A callout above the document top is out of reach of scrolling.
const flipped = ref(false);
const placement = computed<Placement>(() => (flipped.value ? 'bottom' : props.placement));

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

// The callout is a top-layer popover, so it has no scrollable ancestor and
// scrollIntoView on it does nothing. Scroll the anchor, let Floating UI drag the
// callout along, then correct the remainder.
function reveal(callout: Element) {
  const el = host.value;
  if (!el || !overflow(callout)) return;

  el.scrollIntoView({ block: 'center' });
  setTimeout(() => {
    const rest = overflow(callout);
    if (rest) (scroller(el) ?? pageScroller(el)).scrollBy({ top: rest });
  }, 100);
}

// NLDD reveals the callout 200ms after activation, so wait that out before measuring.
watch(
  () => props.active,
  (active) => {
    if (!active) {
      flipped.value = false;
      return;
    }
    setTimeout(() => {
      const callout = host.value?.shadowRoot?.querySelector('[role="dialog"], [role="region"]');
      if (!callout) return;

      const { top } = callout.getBoundingClientRect();
      if (top + pageScroller(host.value).scrollTop < FOLD_MARGIN && props.placement === 'top') {
        flipped.value = true;
        return;
      }
      reveal(callout);
    }, 250);
  },
  { immediate: true },
);

// NLDD fires close with detail.reason: 'completed' | 'dismissed'.
// It does not bubble, but the name is generic: a close bubbling up from the
// control in the slot would land here too, so only handle our own.
function onClose(e: Event) {
  if (e.target !== e.currentTarget) return;
  // A closed callout also fires this, and a card list mounts one hint per row:
  // one click produced dozens of these and a tour consumer counted every one.
  if (!props.active) return;
  emit('close', (e as CustomEvent<{ reason?: string }>).detail?.reason ?? 'dismissed');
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
    dismissible
    @close="onClose"
    @click="onClick"
  >
    <slot />
  </nldd-just-in-time-education>
</template>
