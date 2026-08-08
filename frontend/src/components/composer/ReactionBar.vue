<!--
  Reaction bar: shows existing emoji reactions as badge-buttons and an
  add-reaction button that opens the EmojiPicker. Optimistic updates with
  rollback on server error.
  Hover/focus on a badge opens ReactorPopover listing who reacted.
-->
<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref, useId, watch } from 'vue';

import { useAddReaction, useRemoveReaction } from '../../api/hooks';
import { customEmojiImageUrl, emojiFromName } from '../../lib/emojiLookup';
import { buildSelfReactor } from '../../lib/reactors';
import type { Reactor, ReactionGroup } from '../../types/api';
import ReactorPopover from '../cards/ReactorPopover.vue';
import EmojiPicker from './EmojiPicker.vue';

export type { ReactionGroup };

const props = defineProps<{
  cardId: string;
  postId: string;
  reactions: ReactionGroup[];
  accountId?: string | null;
  currentUser?: Reactor | null;
  disabled?: boolean;
}>();

const local = ref<ReactionGroup[]>(props.reactions);
const pickerOpen = ref(false);
const emojiErrors = reactive(new Set<string>());
watch(() => props.accountId, () => emojiErrors.clear());

// A custom emoji is any name the Unicode map does not resolve.
function isCustomEmoji(name: string): boolean {
  return emojiFromName(name) === `:${name}:`;
}

// Sync optimistic state with server truth when parent refetches the thread.
watch(
  () => props.reactions,
  (next) => {
    local.value = next;
  },
);

const { mutate: addReaction } = useAddReaction();
const { mutate: removeReaction } = useRemoveReaction();

// --- reactor popover (hover/focus driven) ---
const popoverId = useId();
const activeEmoji = ref<string | null>(null);
const activeAnchor = ref<HTMLElement | null>(null);
let closeTimer: ReturnType<typeof setTimeout> | null = null;

const activeGroup = computed(() =>
  activeEmoji.value ? (local.value.find((r) => r.emoji === activeEmoji.value) ?? null) : null,
);
const popoverVisible = computed(
  () => !!activeGroup.value && !!activeAnchor.value && (activeGroup.value.reactors?.length ?? 0) > 0,
);

function cancelClose() {
  if (closeTimer) {
    clearTimeout(closeTimer);
    closeTimer = null;
  }
}
// Short delay so the pointer can travel from badge to popover (hover bridge).
function scheduleClose() {
  cancelClose();
  closeTimer = setTimeout(() => {
    activeEmoji.value = null;
    activeAnchor.value = null;
  }, 140);
}
function closeNow() {
  cancelClose();
  activeEmoji.value = null;
  activeAnchor.value = null;
}
function openFor(r: ReactionGroup, ev: Event) {
  if (props.disabled) return;
  if ((r.reactors?.length ?? 0) === 0) return;
  cancelClose();
  activeEmoji.value = r.emoji;
  activeAnchor.value = ev.currentTarget as HTMLElement;
}

// WCAG 1.4.13: allow Escape to dismiss a hover-opened popover (badge may not have focus).
function onDocKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape') closeNow();
}

watch(popoverVisible, (vis) => {
  if (vis) document.addEventListener('keydown', onDocKeydown);
  else document.removeEventListener('keydown', onDocKeydown);
});

onBeforeUnmount(() => {
  cancelClose();
  document.removeEventListener('keydown', onDocKeydown);
});

function apply(emoji: string, mineNext: boolean) {
  const self = buildSelfReactor(props.currentUser ?? null);
  const existing = local.value.find((r) => r.emoji === emoji);
  if (mineNext) {
    if (existing) {
      local.value = local.value.map((r) =>
        r.emoji === emoji
          ? { ...r, count: r.count + 1, mine: true, reactors: [...(r.reactors ?? []), self] }
          : r,
      );
    } else {
      local.value = [...local.value, { emoji, count: 1, mine: true, reactors: [self] }];
    }
  } else {
    if (!existing) return;
    const nextCount = existing.count - 1;
    if (nextCount <= 0) {
      local.value = local.value.filter((r) => r.emoji !== emoji);
    } else {
      local.value = local.value.map((r) =>
        r.emoji === emoji
          ? { ...r, count: nextCount, mine: false, reactors: (r.reactors ?? []).filter((x) => !x.mine) }
          : r,
      );
    }
  }
}

function handleToggle(emoji: string) {
  if (props.disabled) return;
  const existing = local.value.find((r) => r.emoji === emoji);
  const willBeMine = !existing?.mine;
  apply(emoji, willBeMine);
  const mutate = willBeMine ? addReaction : removeReaction;
  mutate(
    { cardId: props.cardId, postId: props.postId, emoji },
    {
      onError: () => {
        apply(emoji, !willBeMine);
      },
    },
  );
}

function handlePickerSelect(e: { name: string }) {
  pickerOpen.value = false;
  handleToggle(e.name);
}
</script>

<template>
  <div :class="$style.bar">
    <button
      v-for="r in local"
      :key="r.emoji"
      type="button"
      :class="$style.badge"
      :data-mine="r.mine || undefined"
      :disabled="disabled"
      :aria-label="`${r.emoji} ${r.count}`"
      :aria-pressed="Boolean(r.mine)"
      :aria-describedby="activeEmoji === r.emoji && popoverVisible ? popoverId : undefined"
      @click="handleToggle(r.emoji)"
      @mouseenter="openFor(r, $event)"
      @mouseleave="scheduleClose"
      @focus="openFor(r, $event)"
      @blur="scheduleClose"
      @keydown.escape="closeNow"
    >
      <img
        v-if="isCustomEmoji(r.emoji) && accountId && !emojiErrors.has(r.emoji)"
        :class="$style.customEmoji"
        :src="customEmojiImageUrl(r.emoji, accountId)"
        :alt="`:${r.emoji}:`"
        @error="emojiErrors.add(r.emoji)"
      />
      <span v-else :class="$style.glyph">{{ emojiFromName(r.emoji) }}</span>
      <span :class="$style.count">{{ r.count }}</span>
    </button>
    <nldd-tooltip text="Voeg reactie toe">
      <button
        type="button"
        :class="$style.addBtn"
        aria-label="Voeg reactie toe"
        :disabled="disabled"
        @click="pickerOpen = !pickerOpen"
      >
        <nldd-icon name="face-smiling-badge-plus" size="16" aria-hidden="true" />
      </button>
    </nldd-tooltip>
    <EmojiPicker
      v-if="pickerOpen"
      @select="handlePickerSelect"
      @close="pickerOpen = false"
    />
    <ReactorPopover
      v-if="popoverVisible && activeGroup && activeAnchor"
      :id="popoverId"
      :reactors="activeGroup.reactors ?? []"
      :account-id="accountId ?? null"
      :anchor="activeAnchor"
      @enter="cancelClose"
      @leave="scheduleClose"
      @close="closeNow"
    />
  </div>
</template>

<style module>
.bar {
  position: relative;
  display: flex;
  flex-wrap: wrap;
  gap: var(--primitives-space-4);
}

.badge,
.addBtn {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 3px 6px;
  border: 1px solid var(--semantics-dividers-color);
  border-radius: var(--primitives-corner-radius-xs);
  background: var(--semantics-surfaces-base-background-color);
  font-size: 0.8rem;
  color: var(--semantics-content-color);
}

.badge[data-mine] {
  background: color-mix(in oklab, var(--semantics-links-color) 15%, var(--semantics-surfaces-base-background-color));
  border-color: var(--semantics-links-color);
}

.badge:hover:not(:disabled),
.addBtn:hover:not(:disabled) {
  background: var(--semantics-buttons-neutral-tinted-background-color);
}

.badge:disabled,
.addBtn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.customEmoji {
  width: 1.15rem;
  height: 1.15rem;
  object-fit: contain;
  vertical-align: middle;
}

.glyph {
  font-size: 0.95rem;
  line-height: 1;
  transform: translateY(1px);
}

.count {
  color: var(--semantics-content-secondary-color);
}

.addBtn {
  opacity: 0.7;
}

.addBtn:hover:not(:disabled) {
  opacity: 1;
}
</style>
