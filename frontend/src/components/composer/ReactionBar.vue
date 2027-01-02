<!--
  Reaction bar: shows existing emoji reactions as badge-buttons and an
  add-reaction button that opens the EmojiPicker. Optimistic updates with
  rollback on server error.
  Hover/focus on a badge opens ReactorPopover listing who reacted; on touch a
  long press does, without toggling the reaction, with a tab per emoji.

  One bar for both routes: a card's post writes through the card-scoped
  endpoint, a Postvak message through the account-scoped one, and `target`
  decides which. The rendering, the optimistic update and the rollback are the
  same either way - see reactionTarget.ts for why the routes differ at all.
-->
<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, reactive, ref, useId, watch } from 'vue';

import { useAddReaction, useRemoveReaction } from '../../api/hooks';
import { useAddPostvakReaction, useRemovePostvakReaction } from '../../api/unread';
import { customEmojiImageUrl, emojiFromName } from '../../lib/emojiLookup';
import { buildSelfReactor } from '../../lib/reactors';
import { notificationBus } from '../notifications';
import type { Reactor, ReactionGroup } from '../../types/api';
import ReactorPopover from '../cards/ReactorPopover.vue';
import EmojiPicker from './EmojiPicker.vue';
import type { ReactionTarget } from './reactionTarget';

export type { ReactionGroup };

const props = defineProps<{
  /** Where the write goes. Required, and one object rather than a set of
   *  optional ids: a half-filled target is then a type error. */
  target: ReactionTarget;
  postId: string;
  reactions: ReactionGroup[];
  accountId?: string | null;
  currentUser?: Reactor | null;
  disabled?: boolean;
  /** The caller already offers an add-reaction control of its own (the Postvak's
   *  floating action bar does), so this bar only shows what is already there. */
  hideAdd?: boolean;
  /** Shows who reacted and takes no reaction, as in an archived channel. */
  readOnly?: boolean;
}>();

/** `focusAdd`: the last badge went under a keyboard user and the add control is
 *  the caller's (see `hideAdd`), so that should take focus.
 *  `reactionsChange`: the groups after a toggle, and again after a rollback. */
const emit = defineEmits<{ focusAdd: []; reactionsChange: [groups: ReactionGroup[]] }>();

const local = ref<ReactionGroup[]>(props.reactions);
const pickerOpen = ref(false);
const addButton = ref<HTMLButtonElement | null>(null);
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

const { mutate: addCardReaction } = useAddReaction();
const { mutate: removeCardReaction } = useRemoveReaction();
const { mutate: addPostvakReaction } = useAddPostvakReaction();
const { mutate: removePostvakReaction } = useRemovePostvakReaction();

/** What a screen reader gets: the badge count alone changes silently. */
const announcement = ref('');

// --- reactor popover (hover/focus driven) ---
const popoverId = useId();
const activeEmoji = ref<string | null>(null);
const activeAnchor = ref<HTMLElement | null>(null);
/** A long press opened it: the tabbed sheet, which no hover closes. */
const sheet = ref(false);
let closeTimer: ReturnType<typeof setTimeout> | null = null;

const activeGroup = computed(() =>
  activeEmoji.value ? (local.value.find((r) => r.emoji === activeEmoji.value) ?? null) : null,
);
const sheetGroups = computed(() => local.value.filter((r) => (r.reactors?.length ?? 0) > 0));
const popoverVisible = computed(
  () => !!activeGroup.value && !!activeAnchor.value && (activeGroup.value.reactors?.length ?? 0) > 0,
);

// The listed group can go while the sheet is open: its neighbour takes over.
watch(sheetGroups, (groups, previous) => {
  if (!sheet.value || groups.some((g) => g.emoji === activeEmoji.value)) return;
  if (groups.length === 0) {
    closeNow();
    return;
  }
  const at = previous.findIndex((g) => g.emoji === activeEmoji.value);
  activeEmoji.value = groups[Math.min(Math.max(at, 0), groups.length - 1)].emoji;
});
// So does the badge it was anchored to, which would leave it positioned against nothing.
const bar = ref<HTMLElement | null>(null);
watch(local, () => {
  if (!sheet.value || !activeAnchor.value || activeAnchor.value.isConnected) return;
  const badge = [...(bar.value?.querySelectorAll<HTMLElement>('[data-emoji]') ?? [])]
    .find((b) => b.dataset.emoji === activeEmoji.value);
  if (badge) activeAnchor.value = badge;
}, { flush: 'post' });

function cancelClose() {
  if (closeTimer) {
    clearTimeout(closeTimer);
    closeTimer = null;
  }
}
// Short delay so the pointer can travel from badge to popover (hover bridge).
function scheduleClose() {
  // A long press opened it: the finger has left, nothing hovers any more.
  if (sheet.value) return;
  cancelClose();
  closeTimer = setTimeout(() => {
    activeEmoji.value = null;
    activeAnchor.value = null;
  }, 140);
}
function closeNow() {
  cancelClose();
  sheet.value = false;
  activeEmoji.value = null;
  activeAnchor.value = null;
}
function openFor(r: ReactionGroup, anchor: HTMLElement) {
  if (props.disabled) return;
  if ((r.reactors?.length ?? 0) === 0) return;
  cancelClose();
  activeEmoji.value = r.emoji;
  activeAnchor.value = anchor;
}

// --- long press (touch) ---
const LONG_PRESS_MS = 500;
const LONG_PRESS_SLOP_PX = 10;
let pressTimer: ReturnType<typeof setTimeout> | null = null;
let pressOrigin: { x: number; y: number } | null = null;
let swallowClick = false;
/** The badge a finger is holding past the threshold. */
const heldEmoji = ref<string | null>(null);

function cancelPress() {
  if (pressTimer) clearTimeout(pressTimer);
  pressTimer = null;
  pressOrigin = null;
}
function onPointerDown(r: ReactionGroup, ev: PointerEvent) {
  // A fresh gesture: a long press that ended without a click must not eat this one.
  swallowClick = false;
  heldEmoji.value = null;
  cancelPress();
  if (ev.pointerType !== 'touch' || props.disabled || (r.reactors?.length ?? 0) === 0) return;
  const anchor = ev.currentTarget as HTMLElement;
  pressOrigin = { x: ev.clientX, y: ev.clientY };
  pressTimer = setTimeout(() => {
    pressTimer = null;
    pressOrigin = null;
    swallowClick = true;
    heldEmoji.value = r.emoji;
    // The popover hands focus back when it closes, and iOS draws a ring around
    // whatever gets it. Nothing focused, nothing to ring.
    (document.activeElement as HTMLElement | null)?.blur();
    openFor(r, anchor);
    sheet.value = popoverVisible.value;
    // Lifting the finger is a pointerup on the badge, which the popover's light
    // dismiss counts as a tap outside it, unless the badge targets the popover.
    if (sheet.value) anchor.setAttribute('popovertarget', popoverId);
  }, LONG_PRESS_MS);
}
function onPointerMove(ev: PointerEvent) {
  if (!pressOrigin) return;
  const dx = ev.clientX - pressOrigin.x;
  const dy = ev.clientY - pressOrigin.y;
  if (Math.hypot(dx, dy) > LONG_PRESS_SLOP_PX) cancelPress();
}
function endPress(ev: PointerEvent) {
  cancelPress();
  heldEmoji.value = null;
  const anchor = ev.currentTarget as HTMLElement;
  // After the light dismiss has looked at this pointerup, or a later tap on the
  // badge would toggle the popover instead of the reaction.
  setTimeout(() => anchor.removeAttribute('popovertarget'), 0);
}
// The browser follows a long press with the mouse events of a tap; this stops
// them, the click included, so focus does not jump to the badge.
function onTouchEnd(ev: TouchEvent) {
  if (swallowClick) ev.preventDefault();
}
// Android raises its own context menu on a long press.
function onContextMenu(ev: Event) {
  if (pressTimer || heldEmoji.value || swallowClick) ev.preventDefault();
}
function onBadgeClick(ev: MouseEvent, emoji: string) {
  if (swallowClick) {
    // Cancels the popovertarget activation too, should the click still come.
    ev.preventDefault();
    swallowClick = false;
    return;
  }
  const badge = ev.currentTarget as HTMLElement;
  // Not for a pointer: a mouse user would see a focus ring jump to a neighbour.
  const keyboard = badge.matches(':focus-visible');
  const order = local.value.map((r) => r.emoji);
  handleToggle(emoji);
  if (keyboard) void keepFocusNear(badge, order, order.indexOf(emoji));
}

/** A removed badge drops its focus on <body>: the next badge takes it over,
 *  else the previous one, else the add control. */
async function keepFocusNear(badge: HTMLElement, order: string[], at: number) {
  await nextTick();
  if (badge.isConnected) return;
  const active = document.activeElement;
  if (active && active !== document.body && active.isConnected) return;
  const badges = new Map(
    [...(bar.value?.querySelectorAll<HTMLElement>('[data-emoji]') ?? [])].map((b) => [b.dataset.emoji, b]),
  );
  // From `at` itself: a refetch can render the same emoji as a new element.
  const neighbour = [...order.slice(at), ...order.slice(0, at).reverse()]
    .map((e) => badges.get(e))
    .find((b) => b !== undefined);
  if (neighbour) neighbour.focus({ preventScroll: true });
  else if (props.hideAdd) emit('focusAdd');
  else addButton.value?.focus({ preventScroll: true });
}

// WCAG 1.4.13: allow Escape to dismiss a hover-opened popover (badge may not have focus).
// It is for the popover alone: the page or dialog around it closes on Escape too.
function onDocKeydown(e: KeyboardEvent) {
  if (e.key !== 'Escape') return;
  e.stopPropagation();
  e.preventDefault();
  closeNow();
}

watch(popoverVisible, (vis) => {
  if (vis) document.addEventListener('keydown', onDocKeydown, true);
  else document.removeEventListener('keydown', onDocKeydown, true);
});

onBeforeUnmount(() => {
  cancelClose();
  cancelPress();
  document.removeEventListener('keydown', onDocKeydown, true);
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
  emit('reactionsChange', local.value);
}

function handleToggle(emoji: string) {
  if (props.disabled || props.readOnly) return;
  const existing = local.value.find((r) => r.emoji === emoji);
  const willBeMine = !existing?.mine;
  apply(emoji, willBeMine);
  announcement.value = `Reactie ${emoji} ${willBeMine ? 'toegevoegd' : 'verwijderd'}`;

  const onError = () => {
    apply(emoji, !willBeMine);
    announcement.value = `Reactie ${emoji} is mislukt`;
    notificationBus.add({ message: `Reageren met ${emoji} is mislukt.` });
  };

  const target = props.target;
  if (target.kind === 'card') {
    const mutate = willBeMine ? addCardReaction : removeCardReaction;
    mutate({ cardId: target.cardId, postId: props.postId, emoji }, { onError });
    return;
  }
  const mutate = willBeMine ? addPostvakReaction : removePostvakReaction;
  mutate(
    {
      accountId: target.accountId,
      channelId: target.channelId,
      postId: props.postId,
      emoji,
    },
    { onError },
  );
}

/** Closing hands focus back to the button that opened the picker: without it a
 *  keyboard user lands on <body> and starts over. */
function closePicker() {
  pickerOpen.value = false;
  addButton.value?.focus();
}

/** The caller's own add control (see `hideAdd`) writes through the same
 *  optimistic state as a badge click: one reaction row, one truth about it. */
defineExpose({ toggle: (emoji: string) => handleToggle(emoji) });

function handlePickerSelect(e: { name: string }) {
  closePicker();
  handleToggle(e.name);
}
</script>

<template>
  <div
    ref="bar"
    :class="$style.bar"
  >
    <button
      v-for="r in local"
      :key="r.emoji"
      type="button"
      :class="$style.badge"
      :data-emoji="r.emoji"
      :data-mine="r.mine || undefined"
      :data-held="heldEmoji === r.emoji || undefined"
      :disabled="disabled"
      :aria-label="`${r.emoji} ${r.count}`"
      :aria-pressed="Boolean(r.mine)"
      :aria-disabled="readOnly || undefined"
      :aria-describedby="activeEmoji === r.emoji && popoverVisible && !sheet ? popoverId : undefined"
      @click="onBadgeClick($event, r.emoji)"
      @pointerdown="onPointerDown(r, $event)"
      @pointermove="onPointerMove"
      @pointerup="endPress"
      @pointercancel="endPress"
      @touchend="onTouchEnd"
      @contextmenu="onContextMenu"
      @mouseenter="openFor(r, $event.currentTarget as HTMLElement)"
      @mouseleave="scheduleClose"
      @focus="openFor(r, $event.currentTarget as HTMLElement)"
      @blur="scheduleClose"
    >
      <img
        v-if="isCustomEmoji(r.emoji) && accountId && !emojiErrors.has(r.emoji)"
        :class="$style.customEmoji"
        :src="customEmojiImageUrl(r.emoji, accountId)"
        :alt="`:${r.emoji}:`"
        @error="emojiErrors.add(r.emoji)"
      >
      <span
        v-else
        :class="$style.glyph"
      >{{ emojiFromName(r.emoji) }}</span>
      <span :class="$style.count">{{ r.count }}</span>
    </button>
    <nldd-tooltip
      v-if="!hideAdd && !readOnly"
      text="Voeg reactie toe"
    >
      <button
        ref="addButton"
        type="button"
        :class="$style.addBtn"
        aria-label="Voeg reactie toe"
        :aria-expanded="pickerOpen"
        :disabled="disabled"
        @click="pickerOpen = !pickerOpen"
      >
        <nldd-icon
          icon="face-smiling-badge-plus"
          size="16"
          aria-hidden="true"
        />
      </button>
    </nldd-tooltip>
    <EmojiPicker
      v-if="pickerOpen"
      :account-id="accountId ?? null"
      @select="handlePickerSelect"
      @close="closePicker"
    />
    <!-- The badge count changes without a word otherwise, and the picker takes
         the focus away from anything that could carry the change. -->
    <span
      class="visually-hidden"
      role="status"
      aria-live="polite"
    >{{ announcement }}</span>
    <!-- Keyed by mode: the role and the tabs are set up once, on mount. -->
    <ReactorPopover
      v-if="popoverVisible && activeGroup && activeAnchor"
      :id="popoverId"
      :key="sheet ? 'sheet' : 'hover'"
      :reactors="activeGroup.reactors ?? []"
      :account-id="accountId ?? null"
      :anchor="activeAnchor"
      :tabs="sheet ? { groups: sheetGroups, selected: activeGroup.emoji } : null"
      @enter="cancelClose"
      @leave="scheduleClose"
      @close="closeNow"
      @select="activeEmoji = $event"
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

.badge {
  /* iOS otherwise selects the glyph and shows its callout on a long press. */
  user-select: none;
  -webkit-user-select: none;
  -webkit-touch-callout: none;
}

.badge[data-mine] {
  background: color-mix(in oklab, var(--semantics-links-color) 15%, var(--semantics-surfaces-base-background-color));
  border-color: var(--semantics-links-color);
}

.badge[data-held] {
  background: var(--semantics-buttons-neutral-tinted-background-color);
}

.badge:hover:not(:disabled, [aria-disabled='true']),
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
