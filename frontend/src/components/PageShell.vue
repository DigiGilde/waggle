<template>
  <div class="page-shell">
    <nldd-skip-link
      :class="$style.nav"
      text="Direct naar de inhoud"
    >
      <slot name="nav" />
    </nldd-skip-link>
    <main>
      <slot />
    </main>
  </div>
</template>

<style module>
.nav {
  position: sticky;
  top: 0;
  /* Above dragged cards (z-index 2), below modal overlay (z-index 100). */
  z-index: 10;
}
</style>
