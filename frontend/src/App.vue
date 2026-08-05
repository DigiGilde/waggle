<script setup lang="ts">
import { RouterView } from 'vue-router';
import { onMounted, onUnmounted, watch } from 'vue';
import { useQueryClient } from '@tanstack/vue-query';
import { useSettings, qk } from './api/hooks';
import { useTheme } from './stores/theme';
import { useGlobalSearchShortcut } from './composables/useGlobalSearchShortcut';
import { useComposeShortcut } from './composables/useComposeShortcut';
import { useShortcutHelpShortcut } from './composables/useShortcutHelpShortcut';
import { useComposer } from './stores/composer';
import BackendStatusBanner from './components/BackendStatusBanner.vue';
import ComposeOverlay from './components/composer/ComposeOverlay.vue';
import ShortcutHelp from './components/ShortcutHelp.vue';
import MmStatusBanner from './components/MmStatusBanner.vue';
import ToastContainer from './components/toast/ToastContainer.vue';

// Sync theme from server settings to local state on first load.
const settings = useSettings();
const { setTheme, initialize } = useTheme();
initialize();

useGlobalSearchShortcut();

// New-message composer: app-global overlay + its keyboard shortcut.
const { isOpen: composerOpen, close: closeComposer } = useComposer();
useComposeShortcut();

// `?` opens the keyboard-shortcut help.
useShortcutHelpShortcut();

watch(
  () => settings.data.value?.theme,
  (theme) => {
    if (theme) setTheme(theme);
  },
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
  <BackendStatusBanner />
  <MmStatusBanner />
  <RouterView />
  <ComposeOverlay
    :open="composerOpen"
    @close="closeComposer"
  />
  <ShortcutHelp />
  <ToastContainer />
  <!-- aria-live region for DnD announcements (keyboard grab mode). -->
  <div
    id="waggle-live"
    aria-live="polite"
    aria-atomic="true"
    class="visually-hidden"
  />
</template>
