<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';

import { refElement } from '../../lib/refElement';
import SafeMarkdown from '../SafeMarkdown.vue';

const props = withDefaults(
  defineProps<{
    source: string;
    accountId?: string | null;
    lines?: number;
  }>(),
  { accountId: null, lines: 3 },
);

// The collapsed slice keeps DOMPurify's parse cost bounded; a character cut
// would split a markdown link.
const PREVIEW_CHARS = 500;
const expanded = ref(false);
const overflows = ref(false);
const textEl = ref<HTMLElement | null>(null);
const truncated = computed(() => props.source.length > PREVIEW_CHARS || overflows.value);

function measureOverflow(): void {
  const el = textEl.value;
  if (!el || expanded.value) return;
  overflows.value =
    el.scrollHeight > el.clientHeight + 1 ||
    Array.from(el.querySelectorAll('a')).some((a) => a.scrollWidth > a.clientWidth + 1);
}

let resizeObserver: ResizeObserver | null = null;
onMounted(() => {
  measureOverflow();
  if (typeof ResizeObserver !== 'undefined' && textEl.value) {
    resizeObserver = new ResizeObserver(measureOverflow);
    resizeObserver.observe(textEl.value);
  }
});
onBeforeUnmount(() => resizeObserver?.disconnect());
watch(() => props.source, measureOverflow, { flush: 'post' });
</script>

<template>
  <nldd-container
    gap="8"
    horizontal-alignment="left"
  >
    <SafeMarkdown
      :ref="(el: unknown) => (textEl = refElement(el))"
      :class="['wg-prose', $style.text, expanded ? null : ['wg-prose-inline', $style.clamped]]"
      :style="{ '--expandable-lines': lines }"
      :source="expanded ? source : source.slice(0, PREVIEW_CHARS)"
      :account-id="accountId ?? undefined"
    />
    <nldd-button
      v-if="truncated || expanded"
      :class="$style.more"
      size="sm"
      appearance="neutral-tinted"
      :end-icon="expanded ? 'chevron-up-small' : 'chevron-down-small'"
      :text="expanded ? 'Inklappen' : 'Meer lezen'"
      :expanded="expanded || undefined"
      @click="expanded = !expanded"
    />
  </nldd-container>
</template>

<style module>
/* nldd-container sizes its children to their content, so the link ellipsis's
   max-width: 100% would resolve against the link itself. */
.text {
  align-self: stretch;
  min-width: 0;
}

.clamped {
  display: -webkit-box;
  -webkit-line-clamp: var(--expandable-lines, 3);
  -webkit-box-orient: vertical;
  overflow: hidden;
}

/* Above a card's overlay button, like the links and actions. */
.more {
  position: relative;
  z-index: 1;
}
</style>
