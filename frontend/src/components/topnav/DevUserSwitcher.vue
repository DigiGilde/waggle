<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';

import { getClientConfig, switchDevUser, type DevUser } from '../../api/config';

const STORAGE_KEY = 'waggle.devUser';
const devBuild = import.meta.env.DEV || import.meta.env.VITE_DEV_LOGIN === '1';

const users = ref<DevUser[]>([]);
const switching = ref(false);
const activeKey = ref<string>('');

const currentLabel = computed(() => {
  const match = users.value.find((u) => u.key === activeKey.value);
  return match ? `dev: ${match.name}` : 'dev: gebruiker';
});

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

async function onChange(e: Event) {
  const select = e.target as HTMLSelectElement;
  const key = select.value;
  if (!key) return;
  switching.value = true;
  try {
    await switchDevUser(key);
    try {
      localStorage.setItem(STORAGE_KEY, key);
    } catch {
      // ignore: switch already happened; only the label memory is lost.
    }
    window.location.reload();
  } catch {
    switching.value = false;
    select.value = '';
  }
}
</script>

<template>
  <div v-if="users.length" :class="$style.wrap">
    <select
      :class="$style.devSelect"
      :disabled="switching"
      aria-label="Wissel van dev-gebruiker"
      @change="onChange"
    >
      <option value="">{{ currentLabel }}</option>
      <option v-for="u in users" :key="u.key" :value="u.key">{{ u.name }}</option>
    </select>
  </div>
</template>

<style module>
.wrap {
  position: absolute;
  right: var(--space-6);
  top: 50%;
  transform: translateY(-50%);
  display: inline-flex;
  align-items: center;
}

.devSelect {
  width: auto;
  font-family: inherit;
  font-size: var(--text-sm);
  font-weight: var(--font-weight-medium);
  color: var(--color-primary-fg);
  background: var(--semantics-links-color);
  border: 0;
  border-radius: var(--radius-sm);
  padding: 4px var(--space-2);
  cursor: pointer;
}
.devSelect:disabled {
  opacity: 0.6;
  cursor: progress;
}
.devSelect:focus-visible {
  outline: 2px solid var(--color-focus);
  outline-offset: 2px;
}
</style>
