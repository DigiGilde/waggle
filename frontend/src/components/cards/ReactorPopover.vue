<!--
  Tooltip listing who reacted with an emoji: avatar + name per reactor, "Jij"
  first. Built on nldd-popover (native top-layer + Floating UI positioning +
  light-dismiss). Hover/focus-driven: the parent (ReactionBar) mounts this on
  hover/focus and we open it against the badge. We emit
  enter/leave so the parent's hover-bridge keeps it open while the pointer is
  over the list, and close on the popover's native dismiss (Escape / outside).
  With `tabs` (a long press opened it) it is a dialog instead, with a tab per
  reaction group above the list.
-->
<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue';

import type { ReactionGroup, Reactor } from '../../types/api';
import { customEmojiImageUrl, emojiFromName } from '../../lib/emojiLookup';
import { mmAvatarUrl } from '../../lib/mmLinks';
import { reactorLabel, sortReactorsMineFirst } from '../../lib/reactors';
import { initials } from './cardViewUtils';

const props = defineProps<{
  id: string;
  reactors: Reactor[];
  accountId: string | null;
  anchor: HTMLElement;
  /** Set when a long press opened it: every group as a tab, `selected` the one listed. */
  tabs?: { groups: ReactionGroup[]; selected: string } | null;
}>();
const emit = defineEmits<{ enter: []; leave: []; close: []; select: [emoji: string] }>();

interface NlddPopoverEl extends HTMLElement {
  anchorElement: Element | null;
  open: boolean;
}

const popoverRef = ref<NlddPopoverEl | null>(null);
const ordered = computed(() => sortReactorsMineFirst(props.reactors));

const emojiErrors = reactive(new Set<string>());
function showImage(emoji: string): boolean {
  return emojiFromName(emoji) === `:${emoji}:` && !!props.accountId && !emojiErrors.has(emoji);
}
const tabId = (emoji: string) => `${props.id}-tab-${emoji}`;
const panelId = () => `${props.id}-panel`;

function onTabChange(event: Event) {
  const emoji = (event as CustomEvent<{ item: HTMLElement }>).detail?.item?.dataset.emoji;
  if (emoji) emit('select', emoji);
}

// NLDD moves focus into every popover it opens. The list a hover or a focus
// shows is a tooltip: focus stays on the badge, or in the field being typed in.
// NLDD opens one on interest without focus, but only from its own buttons
// (design-system#368), and the badges are not.
let focusBefore: HTMLElement | null = null;
function deepActiveElement(): HTMLElement | null {
  let el = document.activeElement as HTMLElement | null;
  while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement as HTMLElement;
  return el;
}
function onOpen() {
  if (props.tabs) return;
  if (focusBefore?.isConnected && focusBefore !== document.body) {
    focusBefore.focus({ preventScroll: true });
  } else {
    popoverRef.value?.blur();
  }
}

onMounted(() => {
  const el = popoverRef.value;
  if (!el) return;
  focusBefore = deepActiveElement();
  el.anchorElement = props.anchor;
  // Not show(): before the element's first render, that render closes it again.
  el.open = true;
});
watch(() => props.anchor, (anchor) => {
  if (popoverRef.value) popoverRef.value.anchorElement = anchor;
});
</script>

<template>
  <nldd-popover
    :id="id"
    ref="popoverRef"
    placement="bottom-start"
    :width="tabs ? '20rem' : '14rem'"
    :role="tabs ? 'dialog' : 'tooltip'"
    :accessible-label="tabs ? 'Reacties' : 'Reageerders'"
    @open="onOpen"
    @close="emit('close')"
    @mouseenter="emit('enter')"
    @mouseleave="emit('leave')"
  >
    <div
      v-if="tabs"
      :class="$style.tabs"
    >
      <nldd-tab-bar
        accessible-label="Emoji"
        variant="text"
        @tab-change="onTabChange"
      >
        <!-- Glyph or name in the text, not only the icon slot: the text is the
             tab's accessible name and the overflow menu's label, the icon slot is
             neither. A failed image re-keys the item: its variant is read once. -->
        <nldd-tab-bar-item
          v-for="g in tabs.groups"
          :id="tabId(g.emoji)"
          :key="showImage(g.emoji) ? `${g.emoji}-image` : g.emoji"
          :controls="panelId()"
          :data-emoji="g.emoji"
          :variant="showImage(g.emoji) ? 'icon-and-text' : undefined"
          :text="`${showImage(g.emoji) ? g.emoji : emojiFromName(g.emoji)} ${g.count}`"
          :current="g.emoji === tabs.selected || undefined"
        >
          <!-- width/height size the copy in the "Meer tabs" menu, inside the
               bar's shadow root where the class does not reach. -->
          <img
            v-if="showImage(g.emoji)"
            slot="icon"
            :class="$style.tabEmoji"
            width="20"
            height="20"
            :src="customEmojiImageUrl(g.emoji, accountId!)"
            alt=""
            @error="emojiErrors.add(g.emoji)"
          >
        </nldd-tab-bar-item>
      </nldd-tab-bar>
    </div>
    <div
      :id="tabs ? panelId() : undefined"
      :role="tabs ? 'tabpanel' : undefined"
      :aria-labelledby="tabs ? tabId(tabs.selected) : undefined"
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
    </div>
  </nldd-popover>
</template>

<style module>
/* nldd-popover provides the panel chrome (background, border, shadow, radius,
 * top-layer, positioning); we only lay out + pad the slotted list. */
.tabs {
  padding: var(--primitives-space-8) var(--primitives-space-8) 0;
}
.tabEmoji {
  width: 100%;
  height: 100%;
  object-fit: contain;
}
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
