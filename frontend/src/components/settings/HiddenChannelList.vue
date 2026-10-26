<script setup lang="ts">
// The channels one server hides. A hidden channel has no row on either page,
// so this list is the only way back to it.
import { computed, nextTick, useTemplateRef } from 'vue';

import { useClearTriage, useSetTriage, useTriageRules } from '../../api/unread';
import { menuItemValue } from '../../lib/nlddMenu';
import { showStatusNotification } from '../../lib/statusNotification';
import type { TriageChannelRule } from '../../types/api';
import { notificationBus } from '../notifications';

const props = defineProps<{ accountId: string; accountLabel: string }>();

const list = useTemplateRef<HTMLElement>('list');

const rules = useTriageRules(() => props.accountId, 'hidden');
const setTriage = useSetTriage();
const clearTriage = useClearTriage();

const items = computed(() => rules.data.value?.items ?? []);

function nameOf(rule: TriageChannelRule): string {
  return rule.display_name ?? 'Kanaal niet meer gevonden';
}

/** Left, archived or never named: say so, or the row reads as a nameless gap. */
function supportingText(rule: TriageChannelRule): string {
  if (rule.display_name === null) return 'Je zit er niet meer in, of het is gearchiveerd.';
  return rule.team_display_name ?? '';
}

const DELIVERED_TO = {
  top: 'staat nu op het Postvak.',
  feed: 'staat nu in Meelezen.',
} as const;

/** The focused button leaves with its item: hand focus to the item that took
 *  its place, else the one above, else the section heading. The heading is
 *  looked up now, because the panel drops this list once it is empty. */
function refocusAfterRemoving(rule: TriageChannelRule): () => void {
  const index = items.value.indexOf(rule);
  const heading = list.value?.closest('nldd-simple-section')?.querySelector<HTMLElement>('h2');
  return () => {
    const buttons = list.value?.querySelectorAll<HTMLElement>('nldd-button') ?? [];
    const next = buttons[index] ?? buttons[index - 1];
    if (next) {
      next.focus();
      return;
    }
    if (!heading) return;
    heading.tabIndex = -1;
    heading.focus();
  };
}

async function deliver(rule: TriageChannelRule, e: Event): Promise<void> {
  const to = menuItemValue(e);
  if (to !== 'top' && to !== 'feed') return;
  const refocus = refocusAfterRemoving(rule);
  const vars = { accountId: props.accountId, channelId: rule.channel_id };
  try {
    await setTriage.mutateAsync({ ...vars, priority: to });
  } catch {
    notificationBus.add({ message: 'Verplaatsen is mislukt.' });
    return;
  }
  await nextTick();
  refocus();
  showStatusNotification({
    message: `${nameOf(rule)} ${DELIVERED_TO[to]}`,
    undo: () => hideAgain(vars),
  });
}

async function forget(rule: TriageChannelRule): Promise<void> {
  const refocus = refocusAfterRemoving(rule);
  const vars = { accountId: props.accountId, channelId: rule.channel_id };
  try {
    await clearTriage.mutateAsync(vars);
  } catch {
    notificationBus.add({ message: 'Verwijderen is mislukt.' });
    return;
  }
  await nextTick();
  refocus();
  showStatusNotification({
    message: 'Het kanaal is uit de lijst verwijderd.',
    undo: () => hideAgain(vars),
  });
}

function hideAgain(vars: { accountId: string; channelId: string }): void {
  void setTriage
    .mutateAsync({ ...vars, priority: 'hidden' })
    .catch(() => notificationBus.add({ message: 'Terugzetten is mislukt.' }));
}
</script>

<template>
  <nldd-list
    ref="list"
    type="form"
    :accessible-label="`Verborgen kanalen op ${accountLabel}`"
  >
    <nldd-list-item
      v-for="rule in items"
      :key="rule.channel_id"
    >
      <nldd-text-cell
        :text="nameOf(rule)"
        :supporting-text="supportingText(rule) || undefined"
      />
      <nldd-cell>
        <!-- Nowhere to deliver a channel that is gone: only the rule can go. -->
        <nldd-button
          v-if="rule.display_name === null"
          type="button"
          appearance="secondary"
          size="sm"
          text="Verwijderen"
          accessible-label="Kanaal niet meer gevonden verwijderen"
          @click="forget(rule)"
        />
        <nldd-button
          v-else
          type="button"
          appearance="secondary"
          size="sm"
          text="Afleveren in"
          expandable
          :accessible-label="`${nameOf(rule)} afleveren in`"
        >
          <nldd-menu
            slot="popup"
            placement="bottom-end"
            @select="deliver(rule, $event)"
          >
            <nldd-menu-item
              value="top"
              text="Postvak"
            />
            <nldd-menu-item
              value="feed"
              text="Meelezen"
            />
          </nldd-menu>
        </nldd-button>
      </nldd-cell>
    </nldd-list-item>
    <nldd-inline-dialog
      v-if="rules.isPending.value"
      slot="empty"
      variant="loading"
      text="Verborgen kanalen laden"
    />
    <nldd-inline-dialog
      v-else-if="rules.isError.value"
      slot="empty"
      variant="alert"
      text="Je verborgen kanalen konden niet worden geladen."
    />
  </nldd-list>
</template>
