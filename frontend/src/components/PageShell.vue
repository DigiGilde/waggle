<template>
  <div class="page-shell">
    <!-- Without href, nldd-skip-link focuses its own nextElementSibling, so
         <main> has to stay the element directly after the wrapper. -->
    <nldd-skip-link
      :class="$style.nav"
      text="Direct naar de inhoud"
    >
      <slot name="nav" />
    </nldd-skip-link>
    <main :class="$style.main">
      <slot />
    </main>
  </div>
</template>

<style module>
/* TopNav's own `position: sticky` is clamped by this wrapper, which is exactly
   as tall as the nav; the stickiness has to sit on the wrapper instead. */
.nav {
  position: sticky;
  top: 0;
  z-index: 10;
}

.main {
  display: flex;
  flex-direction: column;
  flex: 1;
}
</style>
