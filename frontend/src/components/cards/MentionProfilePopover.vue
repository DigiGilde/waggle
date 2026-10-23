<!--
  Profile card for a clicked @-mention, built on nldd-popover (native Popover
  API top-layer + Floating UI positioning + light-dismiss). Parent mounts this
  on click (v-if); we open it against the clicked anchor and
  emit close on the popover's native close (Escape / outside click). Focus
  returns to the mention on unmount (opening from code does not auto-restore).
-->
<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';

import { ACTION_ICON } from '../../lib/cardIcons';
import type { ResolvedMention } from '../../lib/mentions';
import { mmAvatarUrl } from '../../lib/mmLinks';
import { useComposer } from '../../stores/composer';
import { initials } from './cardViewUtils';

const props = defineProps<{
  user: ResolvedMention;
  accountId: string | null;
  anchor: HTMLElement;
}>();
const emit = defineEmits<{ close: [] }>();

interface NlddPopoverEl extends HTMLElement {
  anchorElement: Element | null;
  open: boolean;
}

const popoverRef = ref<NlddPopoverEl | null>(null);
const composer = useComposer();

function writeMessage() {
  if (!props.accountId) return;
  composer.openTo({
    accountId: props.accountId,
    userId: props.user.userId,
    displayName: props.user.displayName,
    username: props.user.username,
    avatarVersion: props.user.avatarVersion,
  });
  emit('close');
}

function onClose() {
  emit('close');
}

// WCAG 1.4.13 + parity with the old popover: Escape dismisses without relying
// on the native popover-light-dismiss. stopPropagation so it does not also
// close a surrounding card-detail modal.
function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    e.stopPropagation();
    emit('close');
  }
}

onMounted(() => {
  const el = popoverRef.value;
  if (!el) return;
  el.anchorElement = props.anchor;
  // Not show(): before the element's first render, that render closes it again.
  el.open = true;
  document.addEventListener('keydown', onKeydown, true);
});

onBeforeUnmount(() => {
  document.removeEventListener('keydown', onKeydown, true);
  props.anchor.focus?.({ preventScroll: true });
});
</script>

<template>
  <nldd-popover
    ref="popoverRef"
    placement="top"
    width="420px"
    role="dialog"
    :accessible-label="`Profiel van ${user.displayName}`"
    @close="onClose"
    @click.stop
  >
    <div :class="$style.body">
      <button
        type="button"
        :class="$style.close"
        aria-label="Sluiten"
        @click="emit('close')"
      >
        <nldd-icon
          icon="dismiss"
          size="16"
          aria-hidden="true"
        />
      </button>

      <div :class="$style.head">
        <nldd-avatar
          size="44"
          :src="user.userId && accountId
            ? mmAvatarUrl(user.userId, accountId, user.avatarVersion)
            : undefined"
          :name="user.displayName || user.username"
          :initials="initials(user.displayName || user.username)"
          decorative
        />

        <div :class="$style.idCol">
          <strong :class="$style.name">{{ user.displayName }}</strong>
          <span
            v-if="user.position"
            :class="$style.title"
          >{{ user.position }}</span>
          <span :class="$style.sub">@{{ user.username }}</span>
        </div>
      </div>

      <div
        v-if="accountId || user.url"
        :class="$style.actions"
      >
        <nldd-button
          v-if="accountId"
          size="sm"
          appearance="primary"
          width="full"
          :start-icon="ACTION_ICON.compose"
          text="Stuur een bericht"
          data-testid="mention-write-message"
          @click="writeMessage"
        />
        <nldd-button
          v-if="user.url"
          size="sm"
          appearance="secondary"
          width="full"
          start-icon="square-arrow-right-top"
          text="Open in Mattermost"
          :href="user.url"
          target="_blank"
        />
      </div>
    </div>
  </nldd-popover>
</template>

<style module>
/* nldd-popover provides the panel chrome (background, border, shadow, radius,
 * top-layer, positioning); we only lay out + pad the slotted content. */
.body {
  position: relative;
  padding: var(--primitives-space-16);
  padding-right: var(--primitives-space-20); /* room for the corner close button */
}

.head {
  display: flex;
  gap: var(--primitives-space-12);
  align-items: flex-start;
}

.idCol {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.close {
  position: absolute;
  top: 0;
  right: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 0;
  background: none;
  border-radius: var(--primitives-corner-radius-xs);
  color: var(--semantics-content-secondary-color);
}
.close:hover {
  color: var(--semantics-content-color);
  background: var(--semantics-buttons-neutral-tinted-background-color);
}
.close:focus-visible {
  outline: var(--semantics-focus-ring-outline);
  outline-offset: var(--semantics-focus-ring-outline-offset);
  box-shadow: var(--semantics-focus-ring-box-shadow);
}

.name {
  font-size: var(--primitives-font-size-100);
  font-weight: var(--primitives-font-weight-body-bold);
  line-height: 1.25;
  color: var(--semantics-content-color);
  overflow-wrap: anywhere;
}
.title {
  font-size: var(--primitives-font-size-90);
  line-height: 1.3;
  margin-top: 2px;
  color: var(--semantics-content-color);
  overflow-wrap: anywhere;
}
.sub {
  font-size: var(--primitives-font-size-80);
  line-height: 1.3;
  margin-top: var(--primitives-space-4);
  color: var(--semantics-content-secondary-color);
  overflow-wrap: anywhere;
}

/* Not nldd-button-group: horizontal, it strips `width` off its buttons, and
 * they have to grow. Side by side they share the row; where that does not fit
 * (the bottom sheet on a phone, a wider system font) each wraps onto a
 * full-width row of its own. */
.actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--primitives-space-8);
  margin-top: var(--primitives-space-16);
}
.actions > nldd-button {
  flex: 1 1 auto;
  width: auto;
}
</style>
