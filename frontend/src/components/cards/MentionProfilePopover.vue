<!--
  Profile card for a clicked @-mention, built on nldd-popover (native Popover
  API top-layer + Floating UI positioning + light-dismiss). Parent mounts this
  on click (v-if); we imperatively show() it against the clicked anchor and
  emit close on the popover's native close (Escape / outside click). Focus
  returns to the mention on unmount (programmatic show() does not auto-restore).
-->
<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';

import type { ResolvedMention } from '../../lib/mentions';
import { initials } from './cardViewUtils';

const props = defineProps<{
  user: ResolvedMention;
  accountId: string | null;
  anchor: HTMLElement;
}>();
const emit = defineEmits<{ close: [] }>();

interface NlddPopoverEl extends HTMLElement {
  anchorElement: Element | null;
  show: () => void;
  hide: () => void;
}

const popoverRef = ref<NlddPopoverEl | null>(null);
const avatarError = ref(false);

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
  el.show();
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
        <nldd-icon name="dismiss" size="16" aria-hidden="true" />
      </button>

      <div :class="$style.head">
        <img
          v-if="user.userId && accountId && !avatarError"
          :class="$style.avatar"
          :src="`/api/mm/avatar/${user.userId}?v=${user.avatarVersion || ''}&account_id=${accountId}`"
          alt=""
          @error="avatarError = true"
        />
        <span v-else :class="$style.avatar" aria-hidden="true">
          {{ initials(user.displayName || user.username) }}
        </span>

        <div :class="$style.idCol">
          <strong :class="$style.name">{{ user.displayName }}</strong>
          <span v-if="user.position" :class="$style.title">{{ user.position }}</span>
          <span :class="$style.sub">@{{ user.username }}</span>
        </div>
      </div>

      <a
        v-if="user.url"
        :class="$style.link"
        :href="user.url"
        target="_blank"
        rel="noopener noreferrer"
      >
        <nldd-icon name="square-arrow-right-top" size="16" aria-hidden="true" />
        <span>Open in Mattermost</span>
      </a>
    </div>
  </nldd-popover>
</template>

<style module>
/* nldd-popover provides the panel chrome (background, border, shadow, radius,
 * top-layer, positioning); we only lay out + pad the slotted content. */
.body {
  position: relative;
  padding: var(--space-4);
  padding-right: var(--space-5); /* room for the corner close button */
}

.head {
  display: flex;
  gap: var(--space-3);
  align-items: flex-start;
}

.avatar {
  width: 44px;
  height: 44px;
  margin-top: 2px;
  border-radius: 50%;
  flex-shrink: 0;
  object-fit: cover;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--semantics-buttons-neutral-tinted-background-color);
  color: var(--semantics-content-secondary-color);
  font-size: var(--primitives-font-size-80);
  font-weight: var(--font-weight-semibold);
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
  border-radius: var(--radius-sm);
  color: var(--semantics-content-secondary-color);
  cursor: pointer;
}
.close:hover {
  color: var(--semantics-content-color);
  background: var(--semantics-buttons-neutral-tinted-background-color);
}
.close:focus-visible {
  outline: none;
  box-shadow: var(--focus-ring);
}

.name {
  font-size: var(--primitives-font-size-100);
  font-weight: var(--font-weight-semibold);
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
  margin-top: var(--space-1);
  color: var(--semantics-content-secondary-color);
  overflow-wrap: anywhere;
}

.link {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-1);
  margin-top: var(--space-4);
  padding-top: var(--space-3);
  border-top: 1px solid var(--semantics-dividers-color);
  font-size: var(--primitives-font-size-80);
  color: var(--semantics-links-color);
  text-decoration: none;
}
.link:hover {
  text-decoration: underline;
}
</style>
