<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';

import { refElement } from '../../lib/refElement';
import { useUnfolded } from '../../stores/unfoldedMessages';
import SafeMarkdown from '../SafeMarkdown.vue';

const props = withDefaults(
  defineProps<{
    /** Of the post it is the text of. */
    postId: string;
    source: string;
    accountId?: string | null;
    lines?: number;
  }>(),
  { accountId: null, lines: 3 },
);

// The collapsed slice keeps DOMPurify's parse cost bounded; a character cut
// would split a markdown link.
const PREVIEW_CHARS = 500;
const expanded = useUnfolded(() => props.postId);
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
  <nldd-container gap="8">
    <SafeMarkdown
      :ref="(el: unknown) => (textEl = refElement(el))"
      :class="['wg-prose', expanded ? null : ['wg-prose-inline', $style.clamped]]"
      :style="{ '--expandable-lines': lines }"
      :source="expanded ? source : source.slice(0, PREVIEW_CHARS)"
      :account-id="accountId ?? undefined"
    />
    <nldd-container
      v-if="truncated || expanded"
      horizontal-alignment="left"
    >
      <nldd-button
        :class="$style.more"
        size="sm"
        appearance="neutral-tinted"
        :end-icon="expanded ? 'chevron-up-small' : 'chevron-down-small'"
        :text="expanded ? 'Inklappen' : 'Meer lezen'"
        :expanded="expanded || undefined"
        @click="expanded = !expanded"
      />
    </nldd-container>
  </nldd-container>
</template>

<style module>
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
