<!--
  Puts one unread message on a list. Meant for an nldd-icon-button's `popup`
  slot in the message action bar.

  Four destinations from two tracks: the task list needs a stage (Doe nu or
  Backlog), Bubble up is Doe nu plus a future time, and the reading list
  refuses both - the API rejects a stage or a bubble_up_at on it.

  Promoting also saves the message in Mattermost - an active card outside your
  saved list is auto-completed by the next sync run.

  Bubble up reuses TimePresetPicker (the same popover BubbleMenuButton and
  SchedulePopover use) rather than a narrower time input of its own. Selecting
  the item swaps nldd-menu for the picker instead of closing the popup; the
  picker needs a real trigger element to anchor to, so we grab the ancestor
  nldd-icon-button before nldd-menu unmounts (light-DOM slotting keeps it a
  real physical ancestor, so `closest()` reaches through the shadow boundary).
-->
<script setup lang="ts">
import { computed, ref } from 'vue';

import { usePromotePost, type PromoteDestination } from '../../api/promote';
import { useSettings } from '../../api/hooks';
import { copyMmLink } from '../../stores/copyLink';
import { mmSchemeFor, toMmUrl } from '../../lib/mmLinks';
import { ACTION_ICON, STAGE_ICON, TRACK_ICON } from '../../lib/cardIcons';
import { menuItemValue } from '../../lib/nlddMenu';
import { bubblePresets, formatScheduleLabel, type CustomMoment } from '../../lib/scheduledTime';
import type { Card } from '../../types/api';
import TimePresetPicker from '../scheduling/TimePresetPicker.vue';
import { notificationBus } from '../notifications';

const props = defineProps<{
  accountId: string;
  channelId: string;
  postId: string;
  /** Mattermost permalink to this message, or null when it cannot be built.
   *  Carries `data-mm-open` so the `m` shortcut opens the same link the item
   *  does - a key does what the control does, and nothing when it is absent. */
  permalink?: string | null;
}>();

/** The card the message now has, made or moved. */
const emit = defineEmits<{ promoted: [card: Card] }>();

const promote = usePromotePost();

// The desktop app opens `mattermost://`; the preference lives in settings.
const settings = useSettings();
const openUrl = computed(() =>
  toMmUrl(props.permalink, mmSchemeFor(!!settings.data.value?.open_links_in_desktop_app)),
);

const DESTINATIONS: Record<string, { destination: PromoteDestination; where: string }> = {
  'todo-doe-nu': { destination: { track: 'todo', stage: 'doe-nu' }, where: 'op je takenlijst, bij Doe nu' },
  'todo-backlog': { destination: { track: 'todo', stage: 'backlog' }, where: 'op je takenlijst, in de backlog' },
  'reading-list': { destination: { track: 'reading_list' }, where: 'op je leeslijst' },
};

async function run(key: string): Promise<void> {
  const choice = DESTINATIONS[key];
  if (!choice) return;
  try {
    const result = await promote.mutateAsync({
      accountId: props.accountId,
      channelId: props.channelId,
      postId: props.postId,
      destination: choice.destination,
    });
    // A revived card is not a fresh one: say so, or the user wonders why
    // nothing happened to a message that was already somewhere.
    const lead = result.created
      ? `Bericht staat ${choice.where}.`
      : `Dit bericht had al een kaart. Die staat nu ${choice.where}.`;
    notificationBus.add({ message: lead });
    emit('promoted', result.card);
  } catch {
    notificationBus.add({ message: 'Op een lijst zetten is mislukt.' });
  }
}

const showBubblePicker = ref(false);
const moment = ref<CustomMoment>();
const bubbleTriggerRef = ref<HTMLElement | null>(null);

async function runBubbleUp(iso: string): Promise<void> {
  showBubblePicker.value = false;
  try {
    const result = await promote.mutateAsync({
      accountId: props.accountId,
      channelId: props.channelId,
      postId: props.postId,
      destination: { track: 'todo', stage: 'doe-nu' },
      bubbleUpAt: iso,
    });
    const when = formatScheduleLabel(iso);
    const lead = result.created
      ? `Bericht komt terug bij Doe nu op ${when}.`
      : `Dit bericht had al een kaart. Die komt terug bij Doe nu op ${when}.`;
    notificationBus.add({ message: lead });
    emit('promoted', result.card);
  } catch {
    notificationBus.add({ message: 'Op een lijst zetten is mislukt.' });
  }
}

function closeBubblePicker(): void {
  showBubblePicker.value = false;
}

function onSelect(e: Event): void {
  const value = menuItemValue(e);
  if (!value) return;
  if (value === 'copy-link') {
    void copyMmLink(props.permalink);
    return;
  }
  if (value === 'bubble-up') {
    bubbleTriggerRef.value = (e.target as HTMLElement).closest('nldd-icon-button');
    showBubblePicker.value = true;
    return;
  }
  void run(value);
}
</script>

<template>
  <nldd-menu
    v-if="!showBubblePicker"
    placement="bottom-end"
    @select="onSelect"
  >
    <nldd-menu-item
      value="todo-doe-nu"
      text="Zet op doe nu"
      :icon="STAGE_ICON['doe-nu']"
    />
    <nldd-menu-item
      value="todo-backlog"
      text="Zet op backlog"
      :icon="STAGE_ICON.backlog"
    />
    <nldd-menu-item
      value="bubble-up"
      text="Zet op bubble up"
      :icon="STAGE_ICON['bubble-up']"
    />
    <nldd-menu-item
      value="reading-list"
      text="Zet op leeslijst"
      :icon="TRACK_ICON.reading_list"
    />
    <nldd-menu-item
      v-if="openUrl"
      :href="openUrl"
      :target="openUrl.startsWith('mattermost:') ? undefined : '_blank'"
      text="Openen in Mattermost"
      icon="square-arrow-right-top"
      data-mm-open
      data-testid="message-open-mm"
    />
    <nldd-menu-item
      v-if="openUrl"
      value="copy-link"
      text="Kopieer link"
      :icon="ACTION_ICON.copyLink"
    />
  </nldd-menu>
  <TimePresetPicker
    v-else
    v-model:moment="moment"
    :presets="bubblePresets()"
    anchor="below-right"
    submit-label="Plannen"
    dialog-label="Bubble up"
    :trigger-ref="bubbleTriggerRef"
    @select="runBubbleUp"
    @close="closeBubblePicker"
  />
</template>
