<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';

import {
  getClientConfig,
  resetDevTerms,
  resetOnboardingHints,
  resetReleaseNotes,
  switchDevUser,
} from '../../api/config';
import type { DevUser } from '../../types/api';

const STORAGE_KEY = 'waggle.devUser';
const devBuild = import.meta.env.DEV || import.meta.env.VITE_DEV_LOGIN === '1';

const users = ref<DevUser[]>([]);
const busy = ref(false);
const activeKey = ref<string>('');

const currentName = computed(
  () => users.value.find((u) => u.key === activeKey.value)?.name ?? 'gebruiker',
);

onMounted(async () => {
  if (!devBuild) return;
  try {
    activeKey.value = localStorage.getItem(STORAGE_KEY) ?? '';
  } catch {
    activeKey.value = '';
  }
  try {
    const cfg = await getClientConfig();
    users.value = cfg.dev_users ?? [];
  } catch {
    users.value = [];
  }
  if (!activeKey.value && users.value.length) {
    activeKey.value = users.value[0].key;
  }
});

async function selectUser(key: string) {
  if (!key || key === activeKey.value || busy.value) return;
  busy.value = true;
  try {
    await switchDevUser(key);
    try {
      localStorage.setItem(STORAGE_KEY, key);
    } catch {
      // ignore: switch already happened; only the label memory is lost.
    }
    window.location.reload();
  } catch {
    busy.value = false;
  }
}

async function resetOnboarding() {
  if (busy.value) return;
  busy.value = true;
  try {
    await Promise.all([resetOnboardingHints(), resetDevTerms()]);
    window.location.reload();
  } catch {
    busy.value = false;
  }
}

async function showReleaseNotesAgain() {
  if (busy.value) return;
  busy.value = true;
  try {
    await resetReleaseNotes();
    window.location.reload();
  } catch {
    busy.value = false;
  }
}

function onMenuSelect(e: Event) {
  // nldd-menu-item's `select` event has no detail; identify the clicked
  // item via e.target (composed=true re-targets to the host).
  const target = e.target;
  if (!(target instanceof HTMLElement)) return;
  const value = target.getAttribute('value');
  if (!value) return;
  if (value === 'reset') {
    resetOnboarding();
    return;
  }
  if (value === 'reset-release-notes') {
    showReleaseNotesAgain();
    return;
  }
  selectUser(value);
}
</script>

<template>
  <div
    v-if="users.length"
    :class="$style.wrap"
  >
    <nldd-icon-button
      icon="person-badge-gear"
      :accessible-label="`Dev-menu (${currentName})`"
      :disabled="busy || undefined"
    >
      <nldd-menu
        slot="popup"
        placement="top-end"
        @select="onMenuSelect"
      >
        <nldd-menu-group text="Dev-gebruiker">
          <nldd-menu-item
            v-for="u in users"
            :key="u.key"
            type="radio"
            :value="u.key"
            :text="u.name"
            :selected="u.key === activeKey || undefined"
          />
        </nldd-menu-group>
        <nldd-menu-divider />
        <nldd-menu-item
          value="reset"
          text="Onboarding opnieuw"
        />
        <nldd-menu-item
          value="reset-release-notes"
          text="Release notes opnieuw"
        />
      </nldd-menu>
    </nldd-icon-button>
  </div>
</template>

<style module>
.wrap {
  /* Dev-only corner button: out of the header so it can never cover the
     brand or menu on narrow screens. Shares the corner with the toast
     stack (z-index 200); a toast briefly covering this button is fine. */
  position: fixed;
  right: var(--primitives-space-16);
  bottom: var(--primitives-space-16);
  z-index: 150;
}
</style>
