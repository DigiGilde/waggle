<!--
  The "drop your files here" overlay shown while a file is being dragged over a
  composer. Shared by ReplyComposer and ComposeOverlay via useFileDropzone, so
  the look lives in one place. Render it with v-if inside a positioned wrapper;
  pointer-events:none keeps the drop reaching that wrapper.
-->
<template>
  <div
    :class="$style.dropzone"
    aria-hidden="true"
  >
    Sleep hier de bijlagen heen die je wilt meesturen
  </div>
</template>

<style module>
.dropzone {
  position: absolute;
  inset: 0;
  z-index: 5;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: var(--primitives-space-12);
  text-align: center;
  border: 2px dashed var(--semantics-links-color);
  border-radius: var(--primitives-corner-radius-sm);
  background: color-mix(
    in srgb,
    var(--semantics-links-color) 8%,
    var(--semantics-surfaces-base-background-color)
  );
  color: var(--semantics-content-color);
  font-size: var(--primitives-font-size-80);
  pointer-events: none;
}
</style>
