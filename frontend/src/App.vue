<script setup lang="ts">
import { RouterView, useRoute } from 'vue-router';
import { onMounted, onUnmounted, watch } from 'vue';
import { useQueryClient } from '@tanstack/vue-query';
import { useSettings, qk } from './api/hooks';
import { useTheme } from './stores/theme';
import { useGlobalShortcuts } from './composables/useGlobalShortcuts';
import { setShortcutsEnabled } from './lib/shortcuts';
import { useComposer } from './stores/composer';
import BackendStatusBanner from './components/BackendStatusBanner.vue';
import DryRunStatusBar from './components/DryRunStatusBar.vue';
import ComposeOverlay from './components/composer/ComposeOverlay.vue';
import ShortcutHelp from './components/ShortcutHelp.vue';
import CopyLinkDialog from './components/CopyLinkDialog.vue';
import MenuLayout from './components/menu/MenuLayout.vue';

const route = useRoute();

// Sync theme from server settings to local state on first load.
const settings = useSettings();
const { setTheme, initialize } = useTheme();
initialize();

useGlobalShortcuts();

// New-message composer: app-global overlay.
const { isOpen: composerOpen, close: closeComposer } = useComposer();

watch(
  () => settings.data.value?.theme,
  (theme) => {
    if (theme) setTheme(theme);
  },
);

// WCAG 2.1.4: mirror the backend setting into the shortcut dispatcher. Until it
// is known the stored value holds, and without one they stay off.
watch(
  () => settings.data.value?.shortcuts_enabled,
  (enabled) => {
    if (enabled !== undefined) setShortcutsEnabled(enabled);
  },
  { immediate: true },
);

// Periodically invalidate /me so the backend can refresh Keycloak
// refresh-tokens on demand while the tab is open (every 4 minutes).
const queryClient = useQueryClient();
let mePollInterval: ReturnType<typeof setInterval> | null = null;

onMounted(() => {
  mePollInterval = setInterval(() => {
    queryClient.invalidateQueries({ queryKey: qk.me });
  }, 4 * 60 * 1000);
});

onUnmounted(() => {
  if (mePollInterval) clearInterval(mePollInterval);
});
</script>

<template>
  <nldd-status-bar
    variant="warning"
    text="Bètaversie - Waggle is in ontwikkeling en kan fouten bevatten"
    data-testid="beta-banner"
  />
  <BackendStatusBanner />
  <DryRunStatusBar />
  <nldd-shell>
    <MenuLayout v-if="route.meta.requiresAuth && route.meta.hasMenu !== false">
      <RouterView />
    </MenuLayout>
    <RouterView v-else />
  </nldd-shell>
  <ComposeOverlay
    :open="composerOpen"
    @close="closeComposer"
  />
  <ShortcutHelp />
  <CopyLinkDialog />
  <!-- aria-live region for DnD announcements (card move, drag drop). -->
  <div
    id="waggle-live"
    aria-live="polite"
    aria-atomic="true"
    class="visually-hidden"
  />
  <!-- `hidden` still feeds aria-describedby, and keeps it out of reading order. -->
  <span
    id="card-open-hint"
    hidden
  >Enter opent een kaart</span>
</template>
