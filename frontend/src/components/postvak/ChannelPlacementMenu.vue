<!--
  Where a channel lives: the Postvak, Meelezen, or nowhere. Meant for an nldd-icon-button's
  `popup` slot on the row header. Also Mattermost's own "follow every new
  thread" setting for the channel: a thread you do not follow never makes a row
  unread, so for a channel where the replies matter this is what brings them in.

  The Postvak seeds that split from the Mattermost sidebar. Once the user has
  overruled the seed the sidebar no longer moves this channel, which is
  invisible from the row itself - hence the item that hands it back, and the
  footer that says who decides now.

  Every move takes the row off the page it is on, so each one answers with a
  notification that names where it went and offers the inverse call as undo.
-->
<script setup lang="ts">
import { computed, nextTick } from 'vue';

import {
  rowKey,
  useClearTriage,
  useSetAutoFollowThreads,
  useSetTriage,
  type PostvakRowData,
} from '../../api/unread';
import type { TriagePriority } from '../../types/api';
import { focusAdjacentCard } from '../../composables/useCardKeyboardNav';
import { menuItemValue } from '../../lib/nlddMenu';
import { showStatusNotification } from '../../lib/statusNotification';
import { notificationBus } from '../notifications';

const props = defineProps<{ row: PostvakRowData }>();

const setTriage = useSetTriage();
const clearTriage = useClearTriage();
const setAutoFollow = useSetAutoFollowThreads();

const PLACEMENT_OPTIONS: { value: TriagePriority; label: string }[] = [
  { value: 'top', label: 'Postvak' },
  { value: 'feed', label: 'Meelezen' },
  { value: 'hidden', label: 'Verborgen kanalen' },
];

const MOVED_TO: Record<TriagePriority, string> = {
  top: 'staat nu op het Postvak.',
  feed: 'staat nu in Meelezen.',
  hidden:
    'staat nu bij Verborgen kanalen in Instellingen. Berichten waarin je bij naam wordt genoemd, zie je nog wel op je Postvak.',
};

const name = computed(() => props.row.display_name || 'Dit kanaal');
/** Only an override can be cleared: a sidebar-derived or default placement has
 *  nothing of the user's in it. */
const hasOverride = computed(() => props.row.priority_source === 'channel_rule');
const seededByMute = computed(() => props.row.priority_source === 'muted');

function vars() {
  return { accountId: props.row.accountId, channelId: props.row.channel_id };
}

function fail(what: string): void {
  notificationBus.add({ message: `${what} is mislukt.` });
}

/** Put the row back exactly as it stood: an override goes back as an override,
 *  a sidebar-derived placement back to the sidebar. Snapshotted before the
 *  move - undo runs seconds later, against a row the mutation has refreshed. */
function restore(before: { priority: TriagePriority; override: boolean }): void {
  const back = before.override
    ? setTriage.mutateAsync({ ...vars(), priority: before.priority })
    : clearTriage.mutateAsync(vars());
  void back.catch(() => fail('Terugzetten'));
}

async function choose(to: TriagePriority): Promise<void> {
  const before = { priority: props.row.priority, override: hasOverride.value };
  const key = rowKey(props.row);
  try {
    await setTriage.mutateAsync({ ...vars(), priority: to });
  } catch {
    fail('Verplaatsen');
    return;
  }
  // The row leaves this page, so the focus it holds leaves with it.
  await nextTick();
  focusAdjacentCard(key);
  showStatusNotification({
    message: `${name.value} ${MOVED_TO[to]}`,
    undo: () => restore(before),
  });
}

async function clear(): Promise<void> {
  const priority = props.row.priority;
  try {
    await clearTriage.mutateAsync(vars());
  } catch {
    fail('Terugzetten naar je zijbalk');
    return;
  }
  showStatusNotification({
    message: `Je Mattermost-zijbalk bepaalt weer waar ${name.value} staat.`,
    undo: () => {
      void setTriage.mutateAsync({ ...vars(), priority }).catch(() => fail('Terugzetten'));
    },
  });
}

async function toggleAutoFollow(): Promise<void> {
  const enabled = !props.row.auto_follow_threads;
  try {
    await setAutoFollow.mutateAsync({ ...vars(), enabled });
  } catch {
    fail(enabled ? 'Antwoorden automatisch volgen aanzetten' : 'Antwoorden automatisch volgen uitzetten');
    return;
  }
  showStatusNotification({
    message: enabled
      ? `Nieuwe antwoorden in ${name.value} komen voortaan in je Postvak.`
      : `Je volgt antwoorden in ${name.value} niet meer automatisch.`,
    undo: () => {
      void setAutoFollow.mutateAsync({ ...vars(), enabled: !enabled }).catch(() => fail('Terugzetten'));
    },
  });
}

function onSelect(e: Event): void {
  const value = menuItemValue(e);
  if (value === 'top' || value === 'feed' || value === 'hidden') {
    if (value !== props.row.priority) void choose(value);
  } else if (value === 'clear') {
    void clear();
  } else if (value === 'auto-follow') {
    void toggleAutoFollow();
  }
}
</script>

<template>
  <nldd-menu
    placement="bottom-end"
    @select="onSelect"
  >
    <nldd-menu-group text="Berichten afleveren in">
      <nldd-menu-item
        v-for="option in PLACEMENT_OPTIONS"
        :key="option.value"
        type="radio"
        :value="option.value"
        :text="option.label"
        :selected="row.priority === option.value || undefined"
      />
    </nldd-menu-group>
    <!-- Outside the group: an action, not a third place a channel can be. -->
    <nldd-menu-item
      v-if="hasOverride"
      value="clear"
      text="Volg mijn Mattermost-zijbalk weer"
      icon="arrow-u-turn-backward"
    />
    <nldd-menu-group text="Antwoorden">
      <nldd-menu-item
        type="checkbox"
        value="auto-follow"
        text="Volg antwoorden in dit kanaal automatisch"
        :selected="row.auto_follow_threads || undefined"
      />
    </nldd-menu-group>
    <p
      v-if="hasOverride"
      slot="footer"
      :class="$style.note"
    >
      Je hebt dit kanaal zelf geplaatst. Je Mattermost-zijbalk verplaatst het
      niet meer.
    </p>
    <p
      v-else-if="seededByMute"
      slot="footer"
      :class="$style.note"
    >
      Dit kanaal staat in Meelezen omdat je het in Mattermost hebt gedempt.
    </p>
  </nldd-menu>
</template>

<style module>
.note {
  margin: 0;
  padding: var(--primitives-space-8) var(--primitives-space-12);
  max-width: 22rem;
  font-size: var(--primitives-font-size-80);
}
</style>
