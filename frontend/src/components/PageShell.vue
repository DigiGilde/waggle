<template>
  <div class="page-shell">
    <nldd-skip-link text="Direct naar de inhoud">
      <slot name="nav" />
    </nldd-skip-link>
    <main>
      <slot />
    </main>
  </div>
</template>
