<!--
  Card action buttons: status row + action row.

  Status row mirrors the precedence used by partitionTodoSections() so the
  active button matches the section the card visually lives in. Todo cards
  get Doe nu / Nieuw / Backlog / Bubble-up / Voltooid; reading-list cards
  get Ongelezen / Bubble-up / Gelezen. Action row holds the notes toggle
  plus the track-switch button at the end.
-->
<script setup lang="ts">
import { computed, ref } from 'vue';

import { useCancelCleanup, usePatchCard } from '../../api/hooks';
import { scheduleCleanupNotification } from '../../lib/cleanupNotification';
import { shortcutFor } from '../../lib/shortcuts';
import { showStatusNotification } from '../../lib/statusNotification';
import { OVERVIEW_ICON, STAGE_ICON, TRACK_ICON } from '../../lib/cardIcons';
import type { Card } from '../../types/api';
import BubbleMenuButton from './BubbleMenuButton.vue';

const props = defineProps<{
  card: Card;
  showNotes: boolean;
  onToggleNotes: () => void;
  // Called after the card is marked completed (Voltooid / Gelezen) so the
  // modal can close in one click instead of mark-then-close.
  onCompleted?: () => void;
}>();

const patch = usePatchCard();
const cancelCleanup = useCancelCleanup();

const isReadingList = computed(() => props.card.track === 'reading_list');
const isCompleted = computed(() => props.card.completed_at !== null);

// Active status for todo cards. Mirrors partitionTodoSections() precedence
// minus the modal-specific Nieuw caveat: viewed_at is set the moment the user
// opens the modal, so Nieuw is normally inactive here -- the button exists
// as a "mark as new again" reset.
type TodoStage = 'nieuw' | 'backlog' | 'doe-nu' | 'bubble-up' | 'voltooid';
const activeStage = computed<TodoStage>(() => {
  if (props.card.completed_at !== null) return 'voltooid';
  const bubbleMs = props.card.bubble_up_at ? Date.parse(props.card.bubble_up_at) : null;
  if (bubbleMs !== null && bubbleMs > Date.now()) return 'bubble-up';
  if (bubbleMs !== null && bubbleMs <= Date.now()) return 'doe-nu';
  if (props.card.started_at !== null) return 'doe-nu';
  if (props.card.viewed_at === null) return 'nieuw';
  return 'backlog';
});

type ReadingStage = 'ongelezen' | 'bubble-up' | 'gelezen';
const activeReadingStage = computed<ReadingStage>(() => {
  if (props.card.completed_at !== null) return 'gelezen';
  const bubbleMs = props.card.bubble_up_at ? Date.parse(props.card.bubble_up_at) : null;
  if (bubbleMs !== null && bubbleMs > Date.now()) return 'bubble-up';
  return 'ongelezen';
});

function performComplete() {
  const wasNotDone = !isCompleted.value;
  patch.mutate({ id: props.card.id, completed_at: new Date().toISOString() });
  if (wasNotDone && props.card.source === 'mattermost') {
    scheduleCleanupNotification({
      card: props.card,
      message: isReadingList.value ? 'Gelezen' : 'Voltooid',
      cancel: (id) => cancelCleanup.mutateAsync(id),
    });
  }
}

function completeWithCleanup() {
  performComplete();
  props.onCompleted?.();
}

// Not native disabled: Tab would skip the current status and never announce it.
function currentStatusAttrs(isCurrent: boolean) {
  return isCurrent ? ({ 'aria-current': 'true', 'aria-disabled': 'true' } as const) : {};
}

function setStage(stage: Exclude<TodoStage, 'bubble-up'>) {
  if (stage === activeStage.value) return;
  if (stage === 'nieuw') {
    patch.mutate({
      id: props.card.id,
      started_at: null,
      completed_at: null,
      bubble_up_at: null,
      viewed_at: null,
    });
  } else if (stage === 'backlog') {
    patch.mutate({
      id: props.card.id,
      started_at: null,
      completed_at: null,
      bubble_up_at: null,
    });
  } else if (stage === 'doe-nu') {
    patch.mutate({
      id: props.card.id,
      started_at: new Date().toISOString(),
      completed_at: null,
      bubble_up_at: null,
    });
  } else {
    completeWithCleanup();
  }
}

function setReadingStage(stage: Exclude<ReadingStage, 'bubble-up'>) {
  if (stage === activeReadingStage.value) return;
  if (stage === 'ongelezen') {
    patch.mutate({ id: props.card.id, completed_at: null });
  } else {
    completeWithCleanup();
  }
}

function moveToReadingList() {
  patch.mutate({ id: props.card.id, track: 'reading_list', completed_at: null, started_at: null });
}

function returnToTodo() {
  patch.mutate({ id: props.card.id, track: 'todo', completed_at: null });
}

// ---------------------------------------------------------------------------
// Keyboard shortcuts (CardDetailsModal's v/l/d/w/b keys). Each wraps the same
// mutation as the matching button, plus a 5s undo notification. run* returns false -
// and does nothing - when that button would be disabled (same rule as
// cardActionBridge). Deliberately no patch.isPending check: a key during an
// in-flight mutation behaves like the fast double-click the buttons already
// allow (their :disabled="patch.isPending..." only blocks the mouse).
// ---------------------------------------------------------------------------

interface StatusSnapshot {
  id: string;
  started_at: string | null;
  completed_at: string | null;
  bubble_up_at: string | null;
  viewed_at: string | null;
}

// CardActions is not keyed on card.id (CardDetailsModal reuses it across a
// j/k step), so props.card can point at a different card by the time undo
// runs. The snapshot freezes the id the action actually applied to.
function snapshotStatus(): StatusSnapshot {
  return {
    id: props.card.id,
    started_at: props.card.started_at,
    completed_at: props.card.completed_at,
    bubble_up_at: props.card.bubble_up_at,
    viewed_at: props.card.viewed_at,
  };
}

function restoreStatus(id: string, fields: Partial<Omit<StatusSnapshot, 'id'>>) {
  patch.mutate({ id, ...fields });
}

// 'v': one-way complete, same mutation as the Voltooid/Gelezen button minus
// its onCompleted call - the modal decides what "done" means for a keyboard
// press (advance, or close on the last card) instead of always closing.
function runComplete(): boolean {
  if (isCompleted.value) return false;
  performComplete();
  return true;
}

// 'l': todo only, mirrors the Backlog button's own disabled state.
function runBacklog(): boolean {
  if (isReadingList.value || activeStage.value === 'backlog') return false;
  const before = snapshotStatus();
  setStage('backlog');
  showStatusNotification({
    message: 'Naar backlog',
    undo: () => restoreStatus(before.id, {
      started_at: before.started_at,
      completed_at: before.completed_at,
      bubble_up_at: before.bubble_up_at,
    }),
  });
  return true;
}

// 'd': todo cards go to "Doe nu". Reading-list cards have no "Doe nu"
// button - mirror the "Ongelezen" button instead (same as the list's own
// 'd', which pops a read reading-list card back to unread).
function runDoeNu(): boolean {
  if (isReadingList.value) {
    if (activeReadingStage.value === 'ongelezen') return false;
    const before = snapshotStatus();
    setReadingStage('ongelezen');
    showStatusNotification({
      message: 'Naar nog te lezen',
      undo: () => restoreStatus(before.id, { completed_at: before.completed_at }),
    });
    return true;
  }
  if (activeStage.value === 'doe-nu') return false;
  const before = snapshotStatus();
  setStage('doe-nu');
  showStatusNotification({
    message: 'Naar doe nu',
    undo: () => restoreStatus(before.id, {
      started_at: before.started_at,
      completed_at: before.completed_at,
      bubble_up_at: before.bubble_up_at,
    }),
  });
  return true;
}

// 'w': always available, same as the track-switch button.
function runSwitchTrack(): boolean {
  const before = {
    id: props.card.id,
    track: props.card.track,
    started_at: props.card.started_at,
    completed_at: props.card.completed_at,
  };
  const toReadingList = !isReadingList.value;
  if (toReadingList) moveToReadingList();
  else returnToTodo();
  showStatusNotification({
    message: toReadingList ? 'Naar leeslijst' : 'Naar Nog te doen',
    undo: () => patch.mutate({
      id: before.id, track: before.track, started_at: before.started_at, completed_at: before.completed_at,
    }),
  });
  return true;
}

// 'b': opens the same popover the Bubble up... button opens. Never mutates by
// itself - the popover owns the interaction - so the callback runs only on
// BubbleMenuButton's 'confirmed', never on 'cancelled' (Escape / outside click).
const bubbleRef = ref<InstanceType<typeof BubbleMenuButton> | null>(null);
let pendingBubbleConfirm: (() => void) | null = null;
let pendingBubbleBefore: string | null | undefined;
let pendingBubbleCardId: string | undefined;

function runOpenBubble(onConfirmed: () => void): boolean {
  if (!bubbleRef.value) return false;
  pendingBubbleBefore = props.card.bubble_up_at;
  pendingBubbleCardId = props.card.id;
  pendingBubbleConfirm = onConfirmed;
  bubbleRef.value.open();
  return true;
}

// Fires for both a mouse click and the 'b' keyboard flow; only the latter set
// pendingBubbleBefore, so a plain mouse click shows no notification.
function onBubbleConfirmed(iso: string | null) {
  const onConfirmed = pendingBubbleConfirm;
  const before = pendingBubbleBefore;
  const cardId = pendingBubbleCardId;
  pendingBubbleConfirm = null;
  pendingBubbleBefore = undefined;
  pendingBubbleCardId = undefined;
  if (before !== undefined && cardId !== undefined) {
    showStatusNotification({
      message: iso ? 'Bubble up ingepland' : (isReadingList.value ? 'Naar nog te lezen' : 'Naar backlog'),
      undo: () => restoreStatus(cardId, { bubble_up_at: before }),
    });
  }
  onConfirmed?.();
}

function onBubbleCancelled() {
  pendingBubbleConfirm = null;
  pendingBubbleBefore = undefined;
  pendingBubbleCardId = undefined;
}

defineExpose({ runComplete, runBacklog, runDoeNu, runSwitchTrack, runOpenBubble });
</script>

<template>
  <div :class="$style.actions">
    <!-- Status row: todo cards. 5 stages mirror partitionTodoSections. -->
    <div
      v-if="!isReadingList"
      :class="$style.section"
    >
      <div :class="$style.sectionTitle">Status</div>
      <div :class="$style.btnGroup">
        <nldd-tooltip :shortcut="shortcutFor('kaart.doeNu')">
          <button
            type="button"
            :class="[$style.btn, activeStage === 'doe-nu' ? $style.btnActive : '']"
            :disabled="patch.isPending.value"
            v-bind="currentStatusAttrs(activeStage === 'doe-nu')"
            @click="setStage('doe-nu')"
          >
            <nldd-icon
              :icon="STAGE_ICON['doe-nu']"
              size="16"
              aria-hidden="true"
            />
            Doe nu
          </button>
        </nldd-tooltip>
        <button
          type="button"
          :class="[$style.btn, activeStage === 'nieuw' ? $style.btnActive : '']"
          :disabled="patch.isPending.value"
          v-bind="currentStatusAttrs(activeStage === 'nieuw')"
          @click="setStage('nieuw')"
        >
          <nldd-icon
            :icon="STAGE_ICON.nieuw"
            size="16"
            aria-hidden="true"
          />
          Nieuw
        </button>
        <nldd-tooltip :shortcut="shortcutFor('kaart.backlog')">
          <button
            type="button"
            :class="[$style.btn, activeStage === 'backlog' ? $style.btnActive : '']"
            :disabled="patch.isPending.value"
            v-bind="currentStatusAttrs(activeStage === 'backlog')"
            @click="setStage('backlog')"
          >
            <nldd-icon
              :icon="STAGE_ICON.backlog"
              size="16"
              aria-hidden="true"
            />
            Backlog
          </button>
        </nldd-tooltip>
        <BubbleMenuButton
          ref="bubbleRef"
          :card="card"
          variant="full"
          :shortcut="shortcutFor('kaart.bubble')"
          @confirmed="onBubbleConfirmed"
          @cancelled="onBubbleCancelled"
        />
        <nldd-tooltip :shortcut="shortcutFor('kaart.complete')">
          <button
            type="button"
            :class="[$style.btn, activeStage === 'voltooid' ? $style.btnActive : '']"
            :disabled="patch.isPending.value"
            v-bind="currentStatusAttrs(activeStage === 'voltooid')"
            @click="setStage('voltooid')"
          >
            <nldd-icon
              :icon="STAGE_ICON.voltooid"
              size="16"
              aria-hidden="true"
            />
            Voltooid
          </button>
        </nldd-tooltip>
      </div>
    </div>

    <!-- Status row: reading-list cards. 3 stages. -->
    <div
      v-else
      :class="$style.section"
    >
      <div :class="$style.sectionTitle">Status</div>
      <div :class="$style.btnGroup">
        <nldd-tooltip :shortcut="shortcutFor('kaart.doeNu')">
          <button
            type="button"
            :class="[$style.btn, activeReadingStage === 'ongelezen' ? $style.btnActive : '']"
            :disabled="patch.isPending.value"
            v-bind="currentStatusAttrs(activeReadingStage === 'ongelezen')"
            @click="setReadingStage('ongelezen')"
          >
            <nldd-icon
              :icon="STAGE_ICON.ongelezen"
              size="16"
              aria-hidden="true"
            />
            Ongelezen
          </button>
        </nldd-tooltip>
        <BubbleMenuButton
          ref="bubbleRef"
          :card="card"
          variant="full"
          :shortcut="shortcutFor('kaart.bubble')"
          @confirmed="onBubbleConfirmed"
          @cancelled="onBubbleCancelled"
        />
        <nldd-tooltip :shortcut="shortcutFor('kaart.complete')">
          <button
            type="button"
            :class="[$style.btn, activeReadingStage === 'gelezen' ? $style.btnActive : '']"
            :disabled="patch.isPending.value"
            v-bind="currentStatusAttrs(activeReadingStage === 'gelezen')"
            @click="setReadingStage('gelezen')"
          >
            <nldd-icon
              :icon="STAGE_ICON.gelezen"
              size="16"
              aria-hidden="true"
            />
            Gelezen
          </button>
        </nldd-tooltip>
      </div>
    </div>

    <!-- Action row: view-toggles + track-switch (last). -->
    <div :class="$style.section">
      <div :class="$style.sectionTitle">Actie</div>
      <div :class="$style.btnGroup">
        <button
          type="button"
          :class="$style.btn"
          :aria-expanded="showNotes"
          @click="onToggleNotes"
        >
          <nldd-icon
            :icon="OVERVIEW_ICON.notes"
            size="16"
            aria-hidden="true"
          />
          {{ showNotes ? 'Verberg mijn notities' : 'Toon mijn notities' }}
        </button>
        <nldd-tooltip
          v-if="!isReadingList"
          :shortcut="shortcutFor('kaart.switchTrack')"
        >
          <button
            type="button"
            :class="$style.btn"
            :disabled="patch.isPending.value"
            @click="moveToReadingList"
          >
            <nldd-icon
              :icon="TRACK_ICON.reading_list"
              size="16"
            /> Verplaats naar leeslijst
          </button>
        </nldd-tooltip>
        <nldd-tooltip
          v-else
          :shortcut="shortcutFor('kaart.switchTrack')"
        >
          <button
            type="button"
            :class="$style.btn"
            :disabled="patch.isPending.value"
            @click="returnToTodo"
          >
            <nldd-icon
              :icon="TRACK_ICON.todo"
              size="16"
            /> Verplaats naar Nog te doen
          </button>
        </nldd-tooltip>
      </div>
    </div>
  </div>
</template>

<style module>
.actions {
  display: flex;
  flex-direction: column;
  gap: var(--primitives-space-16);
  padding: var(--primitives-space-16);
  border-top: 1px solid var(--semantics-dividers-color);
  background: var(--semantics-surfaces-tinted-background-color);
  border-radius: var(--primitives-corner-radius-sm);
}

.section {
  display: flex;
  flex-direction: column;
  gap: var(--primitives-space-8);
}

.sectionTitle {
  /* Same tier as the reply section's heading and NLDD's form-field label: these
     name a row of buttons, so they are not meta and not secondary. */
  font-weight: var(--primitives-font-weight-body-bold);
}

.btnGroup {
  display: flex;
  gap: var(--primitives-space-8);
  flex-wrap: wrap;
  align-items: center;
}

.btn {
  display: inline-flex;
  align-items: center;
  gap: var(--primitives-space-8);
  background: var(--semantics-surfaces-base-background-color);
  border: 1px solid var(--semantics-dividers-color);
  color: var(--semantics-content-color);
  padding: var(--primitives-space-8) var(--primitives-space-12);
  border-radius: var(--primitives-corner-radius-sm);
  transition: background var(--primitives-transition-duration-fast) var(--primitives-transition-easing-default), border-color var(--primitives-transition-duration-fast) var(--primitives-transition-easing-default);
}
.btn:hover:not(:disabled, [aria-disabled='true']) {
  background: var(--semantics-buttons-neutral-tinted-background-color);
  border-color: var(--semantics-dividers-color);
}
.btn:disabled, .btn[aria-disabled='true'] { opacity: 0.5; cursor: not-allowed; }

.btnActive {
  background: var(--semantics-links-color);
  color: var(--color-primary-fg);
  --context-content-color: var(--color-primary-fg);
  border-color: var(--semantics-links-color);
}
</style>
