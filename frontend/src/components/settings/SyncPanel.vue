<script setup lang="ts">
import { useAccounts, useSyncStatus, useTriggerSync } from '../../api/hooks';

function formatRelative(iso: string | null | undefined): string {
  if (!iso) return 'nog niet gesynchroniseerd';
  const then = new Date(iso).getTime();
  const diffMin = Math.round((Date.now() - then) / 60000);
  if (diffMin < 1) return 'zojuist';
  if (diffMin < 60) return `${diffMin}m geleden`;
  const hours = Math.round(diffMin / 60);
  if (hours < 24) return `${hours}u geleden`;
  const days = Math.round(hours / 24);
  return `${days}d geleden`;
}

const sync = useSyncStatus();
const accounts = useAccounts();
const triggerSync = useTriggerSync();

// sync.data is a Ref - template auto-unwraps it, so use `mm?.x` not `mm.value?.x`.
const mm = sync.data;

function runAll() {
  const mmConnected = (accounts.data.value?.accounts ?? []).find(
    (a) => a.provider === 'mattermost' && a.connected && a.status === 'ok',
  );
  if (mmConnected) triggerSync.mutate('mattermost');
}
</script>

<template>
  <div>
    <ul :class="$style.list">
      <li :class="$style.row">
        <span :class="$style.label">Mattermost</span>
        <span :class="$style.value">
          <template v-if="(accounts.data.value?.accounts ?? []).find(a => a.provider === 'mattermost' && a.connected && a.status === 'ok')">
            laatste sync {{ formatRelative(mm?.mattermost?.last_finished_at) }}
          </template>
          <template v-else>
            niet gekoppeld
          </template>
        </span>
        <span
          v-if="mm?.mattermost?.last_status === 'error' && mm?.mattermost?.last_error"
          :class="$style.error"
        >
          fout: {{ mm?.mattermost?.last_error }}
        </span>
      </li>
    </ul>

    <nldd-button-group orientation="horizontal">
      <nldd-button
        variant="primary"
        :text="triggerSync.isPending.value ? 'Synchroniseren…' : 'Nu synchroniseren'"
        :disabled="!(accounts.data.value?.accounts ?? []).find(a => a.provider === 'mattermost' && a.connected && a.status === 'ok') || triggerSync.isPending.value"
        @click="runAll"
      />
    </nldd-button-group>
  </div>
</template>

<style module>
.list {
  list-style: none;
  padding: 0;
  margin: 0;
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.row {
  display: grid;
  grid-template-columns: 140px 1fr;
  column-gap: var(--space-4);
  align-items: baseline;
  font-size: var(--text-sm);
}

.label {
  font-weight: var(--font-weight-semibold);
  color: var(--semantics-content-color);
}

.value {
  color: var(--semantics-content-secondary-color);
}

.error {
  grid-column: 2;
  color: var(--semantics-content-error-color);
  font-size: var(--text-xs);
}
</style>
