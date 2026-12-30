<!--
  The header every attachment preview shares: filename left, actions right.

  Consumers fill the default slot with `<nldd-toolbar-item slot="end">`
  children; the slot attribute survives into nldd-toolbar's own slots, because
  these are Lit elements and the assignment happens in the light DOM.

  The toolbar's `size` propagates to the controls inside it, so it is the only
  place that decides how big they are - do not size them per button. `md` puts
  the action labels at the same 18px as the filename and every control at 44px,
  the height of the close button at Modal's `close-size="md"`. At `sm` the
  labels measured 16px yet read heavier than the 18px name (475 against 400, in
  a darker colour), which inverted the hierarchy.
-->
<script setup lang="ts">
defineProps<{ name: string }>();
</script>

<template>
  <nldd-toolbar
    size="md"
    :accessible-label="`Acties voor ${name}`"
  >
    <nldd-toolbar-title
      slot="start"
      :text="name"
      max-width="28rem"
    />
    <slot />
  </nldd-toolbar>
</template>
