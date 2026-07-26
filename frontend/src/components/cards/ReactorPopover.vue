<!--
  Tooltip listing who reacted with an emoji: avatar + name per reactor, "Jij"
  first. Built on nldd-popover (native top-layer + Floating UI positioning +
  light-dismiss). Hover/focus-driven: the parent (ReactionBar) mounts this on
  hover/focus and we imperatively show() it against the badge. We emit
  enter/leave so the parent's hover-bridge keeps it open while the pointer is
  over the list, and close on the popover's native dismiss (Escape / outside).
-->
<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';

import type { Reactor } from '../../types/api';
import { reactorLabel, sortReactorsMineFirst } from '../../lib/reactors';
import { initials } from './cardViewUtils';

const props = defineProps<{
  id: string;
  reactors: Reactor[];
  accountId: string | null;
  anchor: HTMLElement;
}>();
const emit = defineEmits<{ enter: []; leave: []; close: [] }>();

interface NlddPopoverEl extends HTMLElement {
  anchorElement: Element | null;
  show: () => void;
  hide: () => void;
}

const popoverRef = ref<NlddPopoverEl | null>(null);
const avatarErrors = reactive(new Set<string>());
const ordered = computed(() => sortReactorsMineFirst(props.reactors));

onMounted(() => {
  const el = popoverRef.value;
  if (!el) return;
  el.anchorElement = props.anchor;
  el.show();
});
</script>

<template>
  <nldd-popover
    :id="id"
    ref="popoverRef"
    placement="bottom-start"
    width="14rem"
    role="tooltip"
    accessible-label="Reageerders"
    @close="emit('close')"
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
  </nldd-popover>
</template>

<style module>
/* nldd-popover provides the panel chrome (background, border, shadow, radius,
 * top-layer, positioning); we only lay out + pad the slotted list. */
.list {
  list-style: none;
  margin: 0;
  padding: var(--space-2);
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}
.row {
  display: flex;
  /* flex-start so a long, wrapping name stays left-aligned under the avatar's
   * first line instead of vertically centering the avatar against 2-3 lines. */
  align-items: flex-start;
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
  font-size: var(--primitives-font-size-70);
  font-weight: var(--font-weight-semibold);
}
.name {
  font-size: var(--primitives-font-size-80);
  /* Match the avatar height so the first line's text centers against the
   * avatar (row uses flex-start); wrapped lines flow below, left-aligned. */
  line-height: 24px;
  color: var(--semantics-content-color);
  overflow-wrap: anywhere;
}
</style>
