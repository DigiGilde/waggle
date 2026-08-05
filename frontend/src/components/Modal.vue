<!--
  Centered modal shell: a fixed backdrop that centers a panel, with a focus trap
  (Tab stays inside, focus restored on close), body-scroll-lock, Escape-to-close
  and backdrop-click-to-close. The one shell every dialog uses so a new overlay
  never hand-rolls the overlay, trap, header, width or scroll region again.

  Header: pass `title` for the standard `<nldd-title>` heading, or fill the
  `#header` slot for a custom header (e.g. a breadcrumb). A close button is
  always rendered top-right. Width comes from the `size` preset (sm/md/lg), not
  an inline `--modal-max-width`. The default slot is the scrollable body;
  `#actions` is an optional footer row that stays out of the scroll region.
-->
<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, useId } from 'vue';

import { useFocusTrap } from '../composables/useFocusTrap';
import { useScrollLock } from '../composables/useScrollLock';

const props = withDefaults(
  defineProps<{
    labelledby?: string;
    title?: string;
    titleSize?: 4 | 5;
    size?: 'sm' | 'md' | 'lg';
    closeLabel?: string;
  }>(),
  { labelledby: undefined, title: undefined, titleSize: 4, size: 'md', closeLabel: 'Sluiten' },
);
const emit = defineEmits<{ close: [] }>();

const modalRef = ref<HTMLElement | null>(null);
useFocusTrap(modalRef);
useScrollLock();

// The built-in title needs an id for aria-labelledby; use the caller's if given,
// else a generated one. A custom #header supplies its own heading + labelledby.
const autoId = useId();
const headingId = computed(() => props.labelledby ?? autoId);
const ariaLabelledby = computed(() => (props.title ? headingId.value : props.labelledby));

function onEsc(e: KeyboardEvent) {
  // Inner popups (LinkBar, EmojiPicker) stopPropagation their own Escape, so a
  // reaching Escape means "close the modal".
  if (e.key === 'Escape') emit('close');
}
onMounted(() => document.addEventListener('keydown', onEsc));
onUnmounted(() => document.removeEventListener('keydown', onEsc));
</script>

<template>
  <div
    :class="$style.overlay"
    data-testid="modal-backdrop"
    @click="emit('close')"
  >
    <div
      ref="modalRef"
      :class="$style.modal"
      :data-size="size"
      role="dialog"
      aria-modal="true"
      :aria-labelledby="ariaLabelledby"
      tabindex="-1"
      @click.stop
    >
      <header
        v-if="title || $slots.header"
        :class="$style.header"
      >
        <nldd-title
          v-if="title"
          :size="titleSize"
          :class="$style.heading"
        >
          <h2 :id="headingId">
            {{ title }}
          </h2>
        </nldd-title>
        <div
          v-else
          :class="$style.heading"
        >
          <slot name="header" />
        </div>
        <nldd-icon-button
          icon="dismiss"
          :accessible-label="closeLabel"
          variant="neutral-transparent"
          :class="$style.close"
          @click="emit('close')"
        />
      </header>

      <div :class="$style.body">
        <slot />
      </div>

      <footer
        v-if="$slots.actions"
        :class="$style.footer"
      >
        <slot name="actions" />
      </footer>
    </div>
  </div>
</template>

<style module>
.overlay {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.45);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: var(--primitives-space-16);
  z-index: 100;
  backdrop-filter: blur(3px);
}

.modal {
  background: var(--semantics-surfaces-base-background-color);
  border-radius: var(--semantics-overlays-corner-radius);
  box-shadow: var(--semantics-overlays-box-shadow);
  max-width: var(--modal-max-width, var(--content-max-width));
  width: 100%;
  max-height: calc(100vh - 2 * var(--primitives-space-16));
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.modal[data-size='sm'] {
  --modal-max-width: min(30rem, 92vw);
}
.modal[data-size='md'] {
  --modal-max-width: min(52rem, 94vw);
}
.modal[data-size='lg'] {
  --modal-max-width: var(--content-max-width);
}

.modal:focus {
  /* The panel takes programmatic focus from the trap and carries role="dialog";
     keep the drop shadow but show no focus halo. */
  outline: none;
  box-shadow: var(--semantics-overlays-box-shadow);
}

.header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--primitives-space-12);
  /* Horizontal inset overridable so a consumer with a wider reading body
     (CardDetailsModal) keeps the header aligned with its content column. */
  padding: var(--primitives-space-16) var(--modal-header-inset, var(--primitives-space-16)) 0;
}

.heading {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: var(--primitives-space-8);
}

.close {
  flex: none;
}

.body {
  overflow-y: auto;
  /* Consumers with their own inner padding (e.g. CardDetailsModal's reading
     column + mobile overrides) set --modal-body-padding: 0 and pad inside. */
  padding: var(--modal-body-padding, var(--primitives-space-16));
  /* Keep a focused child's ring off the scrollport edge while scrolling. */
  scroll-padding-block: var(--primitives-space-8);
}

.footer {
  display: flex;
  justify-content: flex-end;
  gap: var(--primitives-space-8);
  padding: 0 var(--primitives-space-16) var(--primitives-space-16);
}

@media (max-width: 640px) {
  .overlay {
    padding: var(--primitives-space-4);
  }
  /* Higher specificity to override source order for .modal inside .overlay. */
  .overlay .modal {
    max-height: 96vh;
  }
}
</style>
