<!--
  Tooltip listing who reacted with an emoji: avatar + name per reactor, "Jij"
  first. Teleported + floating-ui positioned below the badge. The parent owns
  open/close; we emit enter/leave so it can keep us open while the pointer is
  over the list (hover bridge). role="tooltip" + a stable id let the badge point
  here via aria-describedby. Non-focus-trapping, no focusable children.
-->
<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue';
import { autoUpdate, computePosition, flip, offset, shift } from '@floating-ui/dom';

import type { Reactor } from '../../types/api';
import { reactorLabel, sortReactorsMineFirst } from '../../lib/reactors';
import { initials } from './cardViewUtils';

const props = defineProps<{
  id: string;
  reactors: Reactor[];
  accountId: string | null;
  anchor: HTMLElement;
}>();
const emit = defineEmits<{ enter: []; leave: [] }>();

const cardRef = ref<HTMLElement | null>(null);
const ready = ref(false);
const avatarErrors = reactive(new Set<string>());

const ordered = computed(() => sortReactorsMineFirst(props.reactors));

let stopAutoUpdate: (() => void) | null = null;

function position() {
  const el = cardRef.value;
  if (!el) return;
  void computePosition(props.anchor, el, {
    placement: 'bottom',
    middleware: [offset(8), flip(), shift({ padding: 8 })],
  }).then(({ x, y }) => {
    el.style.left = `${x}px`;
    el.style.top = `${y}px`;
    ready.value = true; // reveal only once placed (no (0,0) flash)
  });
}

onMounted(() => {
  const el = cardRef.value;
  if (el) {
    el.style.position = 'absolute';
    el.style.top = '0';
    el.style.left = '0';
    stopAutoUpdate = autoUpdate(props.anchor, el, position);
  }
});

onBeforeUnmount(() => {
  stopAutoUpdate?.();
});
</script>

<template>
  <Teleport to="body">
    <div
      :id="id"
      ref="cardRef"
      role="tooltip"
      :class="[$style.tip, ready ? $style.ready : null]"
      @mouseenter="emit('enter')"
      @mouseleave="emit('leave')"
    >
      <ul :class="$style.list">
        <li v-for="r in ordered" :key="r.user_id || 'self'" :class="$style.row">
          <img
            v-if="r.user_id && accountId && !avatarErrors.has(r.user_id)"
            :class="$style.avatar"
            :src="`/api/mm/avatar/${r.user_id}?v=${r.avatar_version ?? ''}&account_id=${accountId}`"
            alt=""
            @error="avatarErrors.add(r.user_id)"
          />
          <span v-else :class="$style.avatarFallback" aria-hidden="true">
            {{ initials(reactorLabel(r)) }}
          </span>
          <span :class="$style.name">{{ reactorLabel(r) }}</span>
        </li>
      </ul>
    </div>
  </Teleport>
</template>

<style module>
.tip {
  z-index: 1100;
  width: max-content;
  min-width: 9rem;
  max-width: min(18rem, calc(100vw - 16px));
  max-height: 60vh;
  overflow-y: auto;
  padding: var(--space-2);
  background: var(--semantics-surfaces-base-background-color);
  color: var(--semantics-content-color);
  border: 1px solid var(--semantics-dividers-color);
  border-radius: var(--primitives-corner-radius-md, 8px);
  box-shadow: 0 4px 16px rgb(0 0 0 / 14%);
  opacity: 0;
  transition: opacity 90ms ease-out;
}
.tip.ready {
  opacity: 1;
}
.list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}
.row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-1) var(--space-2);
}
.avatar,
.avatarFallback {
  width: 24px;
  height: 24px;
  border-radius: 50%;
  flex-shrink: 0;
  background: var(--semantics-buttons-neutral-tinted-background-color);
}
.avatar {
  object-fit: cover;
}
.avatarFallback {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--semantics-content-secondary-color);
  font-size: var(--text-xs);
  font-weight: var(--font-weight-semibold);
}
.name {
  font-size: var(--text-sm);
  color: var(--semantics-content-color);
  overflow-wrap: anywhere;
}
</style>
