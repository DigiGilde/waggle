<!--
  Profile card for a clicked @-mention. Teleported, floating-ui-positioned
  above the mention; dismissed on Escape / outside / re-click. Focus moves
  in (no page scroll) and returns to the mention on close.
-->
<script setup lang="ts">
import { onMounted, onBeforeUnmount, ref } from 'vue';
import { autoUpdate, computePosition, flip, offset, shift } from '@floating-ui/dom';

import type { ResolvedMention } from '../../lib/mentions';
import { initials } from './cardViewUtils';

const props = defineProps<{ user: ResolvedMention; anchor: HTMLElement }>();
const emit = defineEmits<{ close: [] }>();

const cardRef = ref<HTMLElement | null>(null);
const avatarError = ref(false);
const ready = ref(false);

let stopAutoUpdate: (() => void) | null = null;

function position() {
  const el = cardRef.value;
  if (!el) return;
  void computePosition(props.anchor, el, {
    placement: 'top',
    middleware: [offset(8), flip(), shift({ padding: 8 })],
  }).then(({ x, y }) => {
    el.style.left = `${x}px`;
    el.style.top = `${y}px`;
    ready.value = true; // reveal only once correctly placed (no (0,0) flash)
  });
}

function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    e.stopPropagation();
    emit('close');
  }
}

function onPointerDown(e: PointerEvent) {
  const t = e.target as Node | null;
  if (cardRef.value?.contains(t as Node)) return;
  if (props.anchor.contains(t as Node)) return; // handled by the toggle
  emit('close');
}

onMounted(() => {
  const el = cardRef.value;
  if (el) {
    el.style.position = 'absolute';
    el.style.top = '0';
    el.style.left = '0';
    stopAutoUpdate = autoUpdate(props.anchor, el, position);
    // preventScroll: card briefly sits at (0,0) - focusing would jump to top.
    el.focus({ preventScroll: true });
  }
  document.addEventListener('keydown', onKeydown, true);
  document.addEventListener('pointerdown', onPointerDown, true);
});

onBeforeUnmount(() => {
  stopAutoUpdate?.();
  document.removeEventListener('keydown', onKeydown, true);
  document.removeEventListener('pointerdown', onPointerDown, true);
  props.anchor.focus?.({ preventScroll: true });
});
</script>

<template>
  <Teleport to="body">
    <div
      ref="cardRef"
      :class="[$style.card, ready ? $style.ready : null]"
      role="dialog"
      :aria-label="`Profiel van ${user.displayName}`"
      tabindex="-1"
    >
      <button
        type="button"
        :class="$style.close"
        aria-label="Sluiten"
        @click="emit('close')"
      >
        <nldd-icon name="dismiss" size="sm" aria-hidden="true" />
      </button>

      <div :class="$style.head">
        <img
          v-if="!avatarError"
          :class="$style.avatar"
          :src="`/api/mm/avatar/${user.userId}?v=${user.avatarVersion || ''}`"
          alt=""
          @error="avatarError = true"
        />
        <span v-else :class="$style.avatar" aria-hidden="true">
          {{ initials(user.displayName || user.username) }}
        </span>

        <div :class="$style.idCol">
          <strong :class="$style.name">{{ user.displayName }}</strong>
          <span v-if="user.position" :class="$style.title">{{ user.position }}</span>
          <span :class="$style.sub">@{{ user.username }}</span>
        </div>
      </div>

      <a
        v-if="user.url"
        :class="$style.link"
        :href="user.url"
        target="_blank"
        rel="noopener noreferrer"
      >
        <nldd-icon name="square-arrow-right-top" size="xs" aria-hidden="true" />
        <span>Open in Mattermost</span>
      </a>
    </div>
  </Teleport>
</template>

<style module>
.card {
  z-index: 1100;
  width: max-content;
  min-width: 13rem;
  max-width: min(20rem, calc(100vw - 16px));
  padding: var(--space-4);
  background: var(--semantics-surfaces-base-background-color);
  color: var(--semantics-content-color);
  border: 1px solid var(--semantics-dividers-color);
  border-radius: var(--primitives-corner-radius-md, 8px);
  box-shadow: 0 4px 16px rgb(0 0 0 / 14%);
  /* Hidden until floating-ui has placed it, so it never flashes at (0,0). */
  opacity: 0;
  transition: opacity 90ms ease-out;
}
.card.ready {
  opacity: 1;
}
.card:focus {
  outline: none;
}
.card:focus-visible {
  outline: none;
  box-shadow: 0 4px 16px rgb(0 0 0 / 14%), var(--focus-ring);
}

/* Avatar top-aligns with the name so the two read as one unit (centering
 * it against the taller 3-line column made the name "float" above it). */
.head {
  display: flex;
  gap: var(--space-3);
  align-items: flex-start;
  /* room for the absolutely-positioned corner close button */
  padding-right: var(--space-5);
}

.avatar {
  width: 44px;
  height: 44px;
  margin-top: 2px; /* align avatar top with the name's cap-height */
  border-radius: 50%;
  flex-shrink: 0;
  object-fit: cover;
  /* Initials fallback (same element shape). */
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--semantics-buttons-neutral-tinted-background-color);
  color: var(--semantics-content-secondary-color);
  font-size: var(--text-sm);
  font-weight: var(--font-weight-semibold);
}

/* Hierarchy via size/weight + deliberate spacing, not equal gaps. */
.idCol {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.close {
  position: absolute;
  top: var(--space-1);
  right: var(--space-1);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 0;
  background: none;
  border-radius: var(--radius-sm);
  color: var(--semantics-content-secondary-color);
  cursor: pointer;
}
.close:hover {
  color: var(--semantics-content-color);
  background: var(--semantics-buttons-neutral-tinted-background-color);
}
.close:focus-visible {
  outline: none;
  box-shadow: var(--focus-ring);
}
.name {
  font-size: var(--text-lg);
  font-weight: var(--font-weight-semibold);
  line-height: 1.25;
  overflow-wrap: anywhere;
}
.title {
  font-size: var(--text-base);
  line-height: 1.3;
  margin-top: 2px;
  color: var(--semantics-content-color);
  overflow-wrap: anywhere;
}
.sub {
  font-size: var(--text-sm);
  line-height: 1.3;
  margin-top: var(--space-1);
  color: var(--semantics-content-secondary-color);
  overflow-wrap: anywhere;
}

.link {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-1);
  margin-top: var(--space-4);
  padding-top: var(--space-3);
  border-top: 1px solid var(--semantics-dividers-color);
  font-size: var(--text-sm);
  color: var(--semantics-links-color);
  text-decoration: none;
}
.link:hover {
  text-decoration: underline;
}
</style>
