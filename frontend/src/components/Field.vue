<!--
  A labeled field: a label above a bordered box (the shared `.field-box` look)
  that lights up when a control inside it is focused. The box hosts any control
  via the default slot; a click on the box padding focuses the control, so the
  whole box behaves like one input.

  Metrics are custom-property driven so each field keeps its own size:
    --field-padding    (default --primitives-space-8)
    --field-min-height (default auto)
-->
<script setup lang="ts">
defineProps<{ label?: string }>();

// Click-to-focus: a click on the box padding (not on a button, input or the
// toolbar, which manage their own focus) puts the caret in the field's control,
// matching ReplyComposer's wrapper. cursor: text on .field-box promises this.
function focusControl(e: MouseEvent) {
  if ((e.target as HTMLElement).closest('button, input, [role="toolbar"]')) return;
  const el = (e.currentTarget as HTMLElement).querySelector<HTMLElement>(
    '[contenteditable="true"], input, textarea',
  );
  if (el && document.activeElement !== el) el.focus();
}
</script>

<template>
  <div :class="$style.field">
    <span
      v-if="label"
      :class="$style.label"
    >{{ label }}</span>
    <div
      :class="[$style.box, 'field-box']"
      @click="focusControl"
    >
      <slot />
    </div>
  </div>
</template>

<style module>
.field {
  display: flex;
  flex-direction: column;
  gap: var(--primitives-space-4);
}

.label {
  color: var(--semantics-content-color);
  font-weight: var(--primitives-font-weight-body-medium);
}

.box {
  padding: var(--field-padding, var(--primitives-space-8));
  min-height: var(--field-min-height, auto);
}
</style>
