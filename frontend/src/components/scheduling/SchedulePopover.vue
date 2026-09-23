<!--
  The chevron's one panel: where the message lands, when it goes out, and what
  happens to the card afterwards. TimePresetPicker's #before slot holds what
  applies to sending regardless of when that happens - the destination radio
  pair and "Markeer kaart als voltooid/gelezen na verzenden"
  (mark_card_done_on_send), which both send paths honour. Only "Annuleer als de
  thread verandert" (abort_on_thread_change) is scheduling-only, so it goes in
  #group-before, inside TimePresetPicker's "Inplannen" group together with the
  presets that commit a schedule.

  `options` says which of the three the surface can honour, and one it cannot
  is not drawn rather than drawn and ignored: a new message has no thread and
  no card, and a Postvak reply has no card to take a thread baseline from.

  The completion-label depends on the card's status: reading-list cards say
  "gelezen" (matches the user's "Markeer als gelezen" affordance there);
  todo cards say "voltooid".

  The completion box is owned by the composer, not here: it rides along on the
  "Verzend" button too, which this panel does not draw, and it resets per
  compose. The abort box only ever leaves through this panel's own `schedule`
  event, so it stays local.

  Picking a destination and closing the panel sends nothing: the choice rides
  along on the primary button, which relabels to "Verzend in kanaal".
-->
<script setup lang="ts">
import { ref, computed, useId, watch } from 'vue';

import { channelTargetParts, type ChannelTarget } from '../../lib/channelLabel';
import type { ReplyScheduleOptions } from '../composer/replyTarget';
import { schedulePresets } from '../../lib/scheduledTime';
import type { OutgoingDestination } from '../../types/api';
import TimePresetPicker from './TimePresetPicker.vue';

export interface SchedulePopoverProps {
  /** Anchor relative to the trigger. Default: below-right (chevron dropdown). */
  anchor?: 'above' | 'below-right';
  /** Which options this surface can honour; the rest is not drawn. */
  options: ReplyScheduleOptions;
  /** Trigger element to exclude from outside-click detection. */
  triggerRef?: HTMLElement | null;
  /** Where the message lands. Owned by the parent so it resets per compose. */
  destination?: OutgoingDestination;
  /** Null when the card has no channel; the channel option is then disabled. */
  channelTarget?: ChannelTarget | null;
  /** Complete the card after sending. Owned by the parent: it applies to the
   * immediate send as well, and resets per compose. */
  markDoneOnSend?: boolean;
}

const props = withDefaults(defineProps<SchedulePopoverProps>(), {
  anchor: 'below-right',
  destination: 'thread',
  channelTarget: null,
  markDoneOnSend: false,
});

const emit = defineEmits<{
  schedule: [args: { iso: string; abortOnThreadChange: boolean; markCardDoneOnSend: boolean }];
  'update:destination': [destination: OutgoingDestination];
  'update:markDoneOnSend': [markDoneOnSend: boolean];
  close: [];
}>();

const abortOnChange = ref(false);

const groupName = useId();
const headingId = useId();

/** A channel post has no thread to watch, so abort-on-change cannot apply. */
const channelDestination = computed(
  () => props.options.destination && props.destination === 'channel',
);

// Sentence-initial: capitalise the lead ("in kanaal" -> "In kanaal"); the name
// itself renders in <strong> in the template, not blue - blue is the link
// colour and this label isn't clickable.
const destinationParts = computed(() => {
  const parts = channelTargetParts(props.channelTarget);
  // A known channel with no name yet reads as "In het kanaal", not "In kanaal".
  if (!parts || (props.channelTarget?.kind === 'channel' && !parts.name)) return null;
  return { lead: parts.lead.charAt(0).toUpperCase() + parts.lead.slice(1), name: parts.name };
});

// The option is disabled for a channel post, so a box ticked before the switch
// would stay visibly ticked while the payload carries false.
watch(channelDestination, (isChannel) => {
  if (isChannel) abortOnChange.value = false;
});

function handleSelect(iso: string) {
  emit('schedule', {
    iso,
    abortOnThreadChange: channelDestination.value ? false : abortOnChange.value,
    markCardDoneOnSend: props.markDoneOnSend,
  });
}

const completionLabel = computed(() =>
  props.options.completion === 'gelezen'
    ? 'Markeer kaart als gelezen na verzenden'
    : 'Markeer kaart als voltooid na verzenden',
);

</script>

<template>
  <TimePresetPicker
    :presets="schedulePresets()"
    :anchor="anchor"
    submit-label="Klaarzetten"
    pick-custom-label="Zelf kiezen…"
    :trigger-ref="triggerRef"
    :dialog-label="options.destination ? 'Bestemming en planning' : 'Plannen'"
    :group-label="options.destination ? 'Inplannen' : undefined"
    @select="handleSelect"
    @close="emit('close')"
  >
    <template
      v-if="options.destination || options.completion"
      #before
    >
      <div
        v-if="options.destination"
        role="group"
        :aria-labelledby="headingId"
        :class="$style.group"
      >
        <p
          :id="headingId"
          :class="$style.heading"
        >Bestemming</p>
        <label :class="$style.option">
          <input
            type="radio"
            :name="groupName"
            value="thread"
            :checked="destination === 'thread'"
            @change="emit('update:destination', 'thread')"
          >
          <span>In de thread</span>
        </label>
        <label :class="$style.option">
          <input
            type="radio"
            :name="groupName"
            value="channel"
            :disabled="!channelTarget"
            :checked="destination === 'channel'"
            @change="emit('update:destination', 'channel')"
          >
          <span v-if="destinationParts && destinationParts.name">{{ destinationParts.lead }} <strong>{{ destinationParts.name }}</strong></span>
          <span v-else-if="destinationParts">{{ destinationParts.lead }}</span>
          <span v-else>In het kanaal</span>
          <small
            v-if="!channelTarget"
            :class="$style.optionHint"
          >
            Deze kaart heeft geen kanaal
          </small>
        </label>
      </div>
      <label
        v-if="options.completion"
        :class="[$style.optionLabel, $style.afterGroup]"
      >
        <input
          type="checkbox"
          :checked="markDoneOnSend"
          @change="(e) => emit('update:markDoneOnSend', (e.target as HTMLInputElement).checked)"
        >
        <span>{{ completionLabel }}</span>
      </label>
    </template>

    <template
      v-if="options.abortOnThreadChange"
      #group-before
    >
      <div :class="$style.options">
        <label :class="$style.optionLabel">
          <input
            type="checkbox"
            :checked="abortOnChange"
            :disabled="channelDestination"
            @change="(e) => abortOnChange = (e.target as HTMLInputElement).checked"
          >
          <span>Annuleer als de thread verandert</span>
          <small :class="$style.optionHint">
            Afgebroken berichten vind je bij Uitgaande post, onder &lsquo;Mislukt&rsquo;
          </small>
        </label>
      </div>
    </template>
  </TimePresetPicker>
</template>

<style module>
.group {
  display: flex;
  flex-direction: column;
  gap: var(--primitives-space-8);
}

.heading {
  margin: 0;
  color: var(--semantics-content-secondary-color);
  font-size: var(--primitives-font-size-70);
}

.option {
  display: grid;
  grid-template-columns: auto 1fr;
  align-items: center;
  column-gap: var(--primitives-space-8);
  cursor: pointer;
  font-size: var(--primitives-font-size-90);
}

.option input {
  margin: 0;
}

.option:has(input:disabled) {
  cursor: default;
}

.option:has(input:disabled) span,
.option:has(input:disabled) .optionHint {
  color: var(--semantics-content-secondary-color);
}

.options {
  display: flex;
  flex-direction: column;
  gap: var(--primitives-space-8);
}

.optionLabel {
  /* Grid rather than flex: the checkbox centres against the label row, and the
     hint sits under the label instead of under the checkbox. This used to be
     flex-start plus margin-top: 3px on the input - a number tuned to a 14px
     label, which stopped lining up when the popover moved to 16px. */
  display: grid;
  grid-template-columns: auto 1fr;
  align-items: center;
  column-gap: var(--primitives-space-8);
  cursor: pointer;
  padding: 0;
}

.optionLabel input {
  margin: 0;
}

/* Same hairline the panel draws under the whole #before block: the completion
   box sits beside the destination, not under its heading. */
.afterGroup {
  border-top: 1px solid var(--semantics-dividers-color);
  margin-top: var(--primitives-space-8);
  padding-top: var(--primitives-space-8);
}

.optionLabel:has(input:disabled) {
  cursor: default;
}

.optionLabel:has(input:disabled) span,
.optionLabel:has(input:disabled) .optionHint {
  color: var(--semantics-content-secondary-color);
}

.optionHint {
  /* Second row, second column: under the label, not under the checkbox. */
  grid-column: 2;
  display: block;
  font-size: var(--primitives-font-size-70);
  color: var(--semantics-content-secondary-color);
  margin-top: 2px;
}
</style>
