<!--
  Centered modal shell around <nldd-window>, a native <dialog> opened with
  showModal(). The browser supplies the backdrop, the focus trap, focus restore,
  Escape and the stacking; this file adds Waggle's header, size presets and
  scroll region. The one shell every dialog uses so a new overlay never
  hand-rolls those again.

  Header: pass `title` for the standard `<nldd-title>` heading, or fill the
  `#header` slot for a custom header (e.g. a breadcrumb). A close button is
  always rendered top-right. Width comes from the `size` preset (sm/md/lg). The
  default slot is the scrollable body; `#actions` is an optional footer row that
  stays out of the scroll region.

  The dialog is named by `accessible-label`, which nldd-window renders as
  aria-label - it has no aria-labelledby. `title` supplies it; a consumer that
  fills `#header` instead must pass `accessibleLabel`.

  The header is hand-written on purpose. nldd-window's own docs point at
  `nldd-page` with a sticky header for a title bar; that was tried on
  2026-08-09 and costs more than it gives here.
  - nldd-page renders a `<main>` in its shadow root. Measured with a dialog
    open: two visible main landmarks in the flattened tree, which is the
    `landmark-one-main` violation `tests/e2e/landmarks.spec.ts` guards
    app-wide. The guidance is written for a window used as a window, not for a
    dialog layered over a route that already has a `<main>`.
  - The scroll region moves into nldd-page's shadow root, so the
    `scroll-padding-block` below stops applying and nothing here can reach it.
    `long-message-thread-scroll.spec.ts` fails on exactly that.

  A message dialog - a question, a sentence, buttons - is a different shape and
  belongs on ConfirmDialog.vue, which wraps NLDD's own nldd-modal-dialog.
-->
<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, useId } from 'vue';

import { useScrollLock } from '../composables/useScrollLock';
import { popOverlayHost, pushOverlayHost } from '../stores/overlayHost';

const props = withDefaults(
  defineProps<{
    labelledby?: string;
    title?: string;
    accessibleLabel?: string;
    titleSize?: 4 | 5;
    size?: 'sm' | 'md' | 'lg';
    // For a body with no intrinsic height - an iframe viewer. Text content sizes
    // itself, so leave it unset there and the window follows the content.
    height?: string;
    closeLabel?: string;
    // `md` only beside a toolbar of that size in `#header`.
    closeSize?: 'sm' | 'md';
  }>(),
  {
    labelledby: undefined,
    title: undefined,
    accessibleLabel: undefined,
    titleSize: 4,
    size: 'md',
    height: undefined,
    closeLabel: 'Sluiten',
    closeSize: 'sm',
  },
);
// `open` lets a consumer act *after* nldd-window's own initial-focus
// management (`_manageFocus()` at the end of `show()`) without racing it -
// see CardDetailsModal's reply-focus handler.
const emit = defineEmits<{ close: []; open: [] }>();

type WindowEl = HTMLElement & { show?: () => void; hide?: () => void; updateComplete?: Promise<unknown> };

const windowRef = ref<WindowEl | null>(null);
const bodyRef = ref<HTMLElement | null>(null);
useScrollLock();

// For a consumer that swaps content in place without closing the dialog
// (e.g. stepping to another card): reset the scroll state this shell owns.
defineExpose({ scrollToTop: () => bodyRef.value?.scrollTo({ top: 0 }) });

// The built-in title needs an id for aria-labelledby; use the caller's if given,
// else a generated one. A custom #header supplies its own heading.
const autoId = useId();
const headingId = computed(() => props.labelledby ?? autoId);
const accessibleName = computed(() => props.accessibleLabel ?? props.title);

const WIDTHS = {
  sm: 'min(30rem, 92vw)',
  md: 'min(52rem, 94vw)',
  lg: 'var(--content-max-width)',
} as const;
const width = computed(() => WIDTHS[props.size]);

let unmounting = false;

onMounted(async () => {
  const el = windowRef.value;
  if (!el) return;
  pushOverlayHost(el);
  // Lit renders its shadow DOM in a microtask, and show() looks the <dialog> up
  // there - without this the very first show() finds nothing and silently no-ops.
  await el.updateComplete;
  if (!unmounting) el.show?.();
});

onBeforeUnmount(() => {
  unmounting = true;
  const el = windowRef.value;
  if (!el) return;
  popOverlayHost(el);
  // close() rather than plain removal, so the browser restores focus to
  // whatever opened the modal.
  el.hide?.();
});

// nldd-window's `close` bubbles and is composed, so a slotted component firing
// its own `close` reaches this listener too. Only the window's own counts.
function onWindowClose(e: Event) {
  if (unmounting || e.target !== windowRef.value) return;
  emit('close');
}

// Same bubbling caveat as `close`: only the window's own `open` counts.
// nldd-window dispatches this AFTER showModal() and _manageFocus() have run
// (see window.js), so a listener here always fires after any focus nldd-window
// sets on its own. It does NOT guarantee a consumer's own async work has
// settled yet - see MessageEditor.vue's `focus()`.
function onWindowOpen(e: Event) {
  if (e.target !== windowRef.value) return;
  emit('open');
}
</script>

<template>
  <nldd-window
    ref="windowRef"
    :class="$style.window"
    :accessible-label="accessibleName"
    :width="width"
    :height="height"
    @close="onWindowClose"
    @open="onWindowOpen"
  >
    <header
      v-if="title || $slots.header"
      :class="$style.header"
    >
      <nldd-title
        v-if="title"
        :size="`display-${titleSize}`"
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
        appearance="neutral-transparent"
        :size="closeSize"
        :class="$style.close"
        @click="windowRef?.hide?.()"
      />
    </header>

    <!-- Cancelling a file picker fires a bubbling `cancel` on its input, which
         nldd-window takes for Escape on its own dialog. -->
    <div
      ref="bodyRef"
      :class="$style.body"
      @cancel.stop
    >
      <slot />
    </div>

    <footer
      v-if="$slots.actions"
      :class="$style.footer"
    >
      <slot name="actions" />
    </footer>
  </nldd-window>
</template>

<style module>
/* A Modal opened inside another would inherit that one's settings. :where()
   keeps the reset below a consumer's own class. */
:where(.window) {
  --modal-body-padding: initial;
  --modal-header-inset: initial;
  --modal-header-block-end: initial;
}

.header {
  display: flex;
  /* flex: none - the header and footer are flex items of nldd-window's column
     and would otherwise shrink to make room for a tall body. */
  flex: none;
  align-items: center;
  justify-content: space-between;
  gap: var(--primitives-space-12);
  /* Horizontal inset overridable so a consumer with a wider reading body
     (CardDetailsModal) keeps the header aligned with its content column.
     No bottom padding by default: the body's own padding supplies the gap under
     the header. A consumer that zeroes that padding for an edge-to-edge body
     (the iframe previews) has to supply it here instead, or the header reads as
     top-heavy - 16px above its content and nothing below. */
  padding: var(--primitives-space-16) var(--modal-header-inset, var(--primitives-space-16))
    var(--modal-header-block-end, 0);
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
  /* nldd-window's .window is a flex column with overflow:hidden and its
     .window__body sets min-height:0, so this is the only scroll region and the
     footer stays out of it. */
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  /* Consumers with their own inner padding (e.g. CardDetailsModal's reading
     column + mobile overrides) set --modal-body-padding: 0 and pad inside. */
  padding: var(--modal-body-padding, var(--primitives-space-16));
  /* Keep a focused child's ring off the scrollport edge while scrolling. */
  scroll-padding-block: var(--primitives-space-8);
}

.footer {
  display: flex;
  flex: none;
  justify-content: flex-end;
  gap: var(--primitives-space-8);
  padding: 0 var(--primitives-space-16) var(--primitives-space-16);
}
</style>
