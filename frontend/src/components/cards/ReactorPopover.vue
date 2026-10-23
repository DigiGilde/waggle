<!--
  Tooltip listing who reacted with an emoji: avatar + name per reactor, "Jij"
  first. Built on nldd-popover (native top-layer + Floating UI positioning +
  light-dismiss). Hover/focus-driven: the parent (ReactionBar) mounts this on
  hover/focus and we open it against the badge. We emit
  enter/leave so the parent's hover-bridge keeps it open while the pointer is
  over the list, and close on the popover's native dismiss (Escape / outside).
-->
<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';

import type { Reactor } from '../../types/api';
import { mmAvatarUrl } from '../../lib/mmLinks';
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
  open: boolean;
}

const popoverRef = ref<NlddPopoverEl | null>(null);
const ordered = computed(() => sortReactorsMineFirst(props.reactors));

onMounted(() => {
  const el = popoverRef.value;
  if (!el) return;
  el.anchorElement = props.anchor;
  // Not show(): before the element's first render, that render closes it again.
  el.open = true;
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
      <li
        v-for="r in ordered"
        :key="r.user_id || 'self'"
        :class="$style.row"
      >
        <nldd-avatar
          size="24"
          :src="r.user_id && accountId
            ? mmAvatarUrl(r.user_id, accountId, r.avatar_version)
            : undefined"
          :name="reactorLabel(r)"
          :initials="initials(reactorLabel(r))"
          decorative
        />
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
  padding: var(--primitives-space-8);
  display: flex;
  flex-direction: column;
  gap: var(--primitives-space-4);
}
.row {
  display: flex;
  /* flex-start so a long, wrapping name stays left-aligned under the avatar's
   * first line instead of vertically centering the avatar against 2-3 lines. */
  align-items: flex-start;
  gap: var(--primitives-space-8);
  padding: var(--primitives-space-4) var(--primitives-space-8);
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
