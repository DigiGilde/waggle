<!--
  Bubble-up (snooze) trigger button. Two variants:
    - 'full': wide button with label (in modal Actions section)
    - 'icon': compact icon-only button (in card list header row)
-->
<script setup lang="ts">
import { computed, ref } from 'vue';

import { usePatchCard } from '../../api/hooks';
import { STAGE_ICON } from '../../lib/cardIcons';
import { bubblePresets, formatScheduleLabel } from '../../lib/scheduledTime';
import TimePresetPicker from '../scheduling/TimePresetPicker.vue';
import type { Card } from '../../types/api';

const props = withDefaults(defineProps<{
  card: Card;
  // 'full' = wide button with label (in modal). 'icon' = compact icon-only
  // button (in reading-list row or where space is limited).
  variant?: 'full' | 'icon';
  // -1 keeps the trigger button out of the Tab order. Used in card lists
  // where Tab is reserved for cross-section navigation.
  tabIndex?: number;
}>(), {
  variant: 'full',
  tabIndex: undefined,
});

const patch = usePatchCard();
const showMenu = ref(false);
const triggerRef = ref<HTMLElement | null>(null);

// Date.now() intentional: determines whether the bubble time is still in the future
const isBubbled = computed(() =>
  !!(props.card.bubble_up_at && new Date(props.card.bubble_up_at).getTime() > Date.now())
);

function bubbleTo(iso: string) {
  patch.mutate({ id: props.card.id, bubble_up_at: iso });
  showMenu.value = false;
}

function clearBubble() {
  patch.mutate({ id: props.card.id, bubble_up_at: null });
  showMenu.value = false;
}

const label = computed(() =>
  props.variant === 'full'
    ? (isBubbled.value ? `Bubble up op ${formatScheduleLabel(props.card.bubble_up_at!)}` : 'Bubble up...')
    : null
);

const triggerTitle = computed(() =>
  props.variant === 'icon'
    ? (isBubbled.value ? `Bubble up op ${formatScheduleLabel(props.card.bubble_up_at!)}` : 'Bubble up...')
    : undefined
);

const clearAction = computed(() =>
  isBubbled.value
    ? { label: 'Pop!', onClick: clearBubble }
    : undefined
);
</script>

<template>
  <div :class="$style.wrapper">
    <button
      ref="triggerRef"
      type="button"
      :class="[
        variant === 'full' ? $style.fullBtn : $style.iconBtn,
        variant === 'full' && isBubbled ? $style.fullBtnActive : '',
      ]"
      :tabindex="tabIndex"
      :disabled="patch.isPending.value"
      aria-haspopup="dialog"
      :aria-expanded="showMenu"
      :aria-label="variant === 'icon' ? 'Bubble up' : undefined"
      :title="triggerTitle"
      @click.stop="showMenu = !showMenu"
    >
      <nldd-icon :name="STAGE_ICON['bubble-up']" size="sm" aria-hidden="true" />
      <span v-if="label">{{ label }}</span>
    </button>
    <TimePresetPicker
      v-if="showMenu"
      :presets="bubblePresets()"
      :anchor="variant === 'icon' ? 'below-right' : 'above'"
      submit-label="Plannen"
      :clear-action="clearAction"
      :trigger-ref="triggerRef"
      @select="bubbleTo"
      @close="showMenu = false"
    />
  </div>
</template>

<style module>
.wrapper {
  position: relative;
  display: inline-flex;
}

/* variant='full' - brede button in Acties-blok. */
.fullBtn {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  background: var(--semantics-surfaces-base-background-color);
  border: 1px solid var(--semantics-dividers-color);
  color: var(--semantics-content-color);
  font-size: var(--text-sm);
  padding: var(--space-2) var(--space-3);
  border-radius: var(--radius-md);
  cursor: pointer;
  transition: background var(--transition-fast), border-color var(--transition-fast);
}
.fullBtn:hover:not(:disabled) {
  background: var(--semantics-buttons-neutral-tinted-background-color);
}
.fullBtn:disabled { opacity: 0.5; cursor: not-allowed; }

.fullBtnActive {
  background: var(--semantics-links-color);
  color: var(--color-primary-fg);
  border-color: var(--semantics-links-color);
}
.fullBtnActive:hover:not(:disabled) { background: var(--semantics-links-color); }

/* variant='icon' - compacte icon-only knop. */
.iconBtn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border: 0;
  background: transparent;
  color: var(--semantics-content-secondary-color);
  border-radius: var(--radius-sm);
  cursor: pointer;
}
.iconBtn:hover:not(:disabled) {
  background: var(--semantics-buttons-neutral-tinted-background-color);
  color: var(--semantics-content-color);
}
.iconBtn:disabled { opacity: 0.5; cursor: not-allowed; }

.menu {
  position: absolute;
  bottom: calc(100% + 4px);
  left: 0;
  z-index: 10;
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

/* Icon-variant: menu klapt onder de knop uit (i.p.v. boven), rechts uitgelijnd. */
.menuBelowRight {
  bottom: auto;
  left: auto;
  top: calc(100% + 4px);
  right: 0;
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
.itemPrimary:hover:not(:disabled) { background: var(--semantics-links-color); filter: brightness(0.95); }

.custom {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  padding: var(--space-2) var(--space-3);
  min-width: 260px;
}

@media (max-width: 480px) {
  .custom { min-width: 0; }
  .customInput { width: 100%; box-sizing: border-box; }
}

.customLabel {
  font-size: var(--text-xs);
  color: var(--semantics-content-secondary-color);
  text-transform: uppercase;
  letter-spacing: 0.04em;
  font-weight: var(--font-weight-semibold);
}

.customInput {
  padding: var(--space-2) var(--space-3);
  border: 1px solid var(--semantics-dividers-color);
  border-radius: var(--radius-md);
  background: var(--semantics-surfaces-base-background-color);
  color: var(--semantics-content-color);
  font-size: var(--text-sm);
  font-family: var(--font-sans);
}
.customInput:focus { border-color: var(--semantics-links-color); outline: none; }

.customActions {
  display: flex;
  justify-content: flex-end;
  gap: var(--space-2);
  margin-top: var(--space-1);
}
</style>
