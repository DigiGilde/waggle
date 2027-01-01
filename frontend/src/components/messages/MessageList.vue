<!-- The list messages sit in: a channel's own, and the one inside a thread. -->
<template>
  <ul :class="$style.list">
    <slot />
  </ul>
</template>

<style module>
.list {
  display: flex;
  flex-direction: column;
  gap: var(--primitives-space-4);
  margin: 0;
  padding: 0;
  list-style: none;
}
</style>
