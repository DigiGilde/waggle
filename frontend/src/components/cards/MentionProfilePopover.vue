<!--
  Profile card for a clicked @-mention, built on nldd-popover (native Popover
  API top-layer + Floating UI positioning + light-dismiss). Parent mounts this
  on click (v-if); we open it against the clicked anchor and
  emit close on the popover's native close (Escape / outside click) or its
  close button. Focus returns to the mention on unmount (opening from code
  does not auto-restore).
-->
<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';

import { ACTION_ICON } from '../../lib/cardIcons';
import type { ResolvedMention } from '../../lib/mentions';
import { mmAvatarUrl } from '../../lib/mmLinks';
import { useComposer } from '../../stores/composer';
import { copyMmLink } from '../../stores/copyLink';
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

function copyLink() {
  void copyMmLink(props.user.url);
  emit('close');
}

function onClose() {
  emit('close');
}

// WCAG 1.4.13 + parity with the old popover: Escape dismisses without relying
// on the native popover-light-dismiss. Both calls keep what
// is around it open: stopPropagation stops the key handlers of a page or dialog,
// and preventDefault cancels a native <dialog>'s own close request.
function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    e.stopPropagation();
    e.preventDefault();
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

        <nldd-icon-button
          :class="$style.close"
          icon="dismiss"
          appearance="neutral-transparent"
          size="sm"
          accessible-label="Sluiten"
          @click="emit('close')"
        />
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
        <nldd-button
          v-if="user.url"
          size="sm"
          appearance="secondary"
          width="full"
          :start-icon="ACTION_ICON.copyLink"
          text="Kopieer link"
          data-testid="mention-copy-link"
          @click="copyLink"
        />
      </div>
    </div>
  </nldd-popover>
</template>

<style module>
/* nldd-popover provides the panel chrome (background, border, shadow, radius,
 * top-layer, positioning); we only lay out + pad the slotted content. */
.body {
  padding: var(--primitives-space-16);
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

/* The sm hit area reaches into the padding, so the 20px icon sits on the
 * content edge, level with the avatar. */
.close {
  flex: none;
  margin-block-start: calc((var(--semantics-controls-sm-min-size) - 20px) / -2);
  margin-inline: auto calc((var(--semantics-controls-sm-min-size) - 20px) / -2);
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
