<!--
  The chevron's one panel: where the message lands, when it goes out, and what
  happens to the card afterwards. TimePresetPicker's #before slot holds what
  applies to sending regardless of when that happens - the destination radio
  pair and "Markeer kaart als voltooid/gelezen na verzenden"
  (mark_card_done_on_send), which both send paths honour. Only "Houd tegen als
  het gesprek verandert" (abort_on_thread_change) is scheduling-only, so it goes in
  #group-before, inside TimePresetPicker's "Inplannen" group together with the
  presets that commit a schedule.

  `options` says which of the three the surface can honour, and one it cannot
  is not drawn rather than drawn and ignored: a new message in a channel has
  no conversation to watch and no card.

  The completion-label depends on the card's status: reading-list cards say
  "gelezen" (matches the user's "Markeer als gelezen" affordance there);
  todo cards say "voltooid".

  The completion box is owned by the composer, not here: it rides along on the
  "Verzend" button too, which this panel does not draw, and it resets per
  compose. The hold-back box only ever leaves through this panel's own
  `schedule` event; the button keeps it, so reopening the panel does not tick
  it again.

  Picking a destination and closing the panel sends nothing: the choice rides
  along on the primary button, which relabels to "Verzend in kanaal".
-->
<script setup lang="ts">
import { computed, useId } from 'vue';

import { channelTargetParts, type ChannelTarget } from '../../lib/channelLabel';
import type { ReplyScheduleOptions } from '../composer/replyTarget';
import { schedulePresets, type CustomMoment } from '../../lib/scheduledTime';
import type { OutgoingDestination } from '../../types/api';
import TimePresetPicker from './TimePresetPicker.vue';

export interface SchedulePopoverProps {
  /** Anchor relative to the trigger. Default: below-right (chevron dropdown). */
  anchor?: 'above' | 'below-right';
  /** Which options this surface can honour; the rest is not drawn. */
  options: ReplyScheduleOptions;
  /** Element the popover hangs off. */
  triggerRef?: HTMLElement | null;
  /** Where the message lands. Owned by the parent so it resets per compose. */
  destination?: OutgoingDestination;
  /** Null when the card has no channel; the channel option is then disabled. */
  channelTarget?: ChannelTarget | null;
  /** Complete the card after sending. Owned by the parent: it applies to the
   * immediate send as well, and resets per compose. */
  markDoneOnSend?: boolean;
  /** Hold the message back when the conversation moves on. Owned by the button,
   * which outlives the panel. */
  holdBack?: boolean;
  /** Date and time typed earlier. Owned by the parent, which outlives the panel. */
  moment?: CustomMoment;
}

const props = withDefaults(defineProps<SchedulePopoverProps>(), {
  anchor: 'below-right',
  destination: 'thread',
  channelTarget: null,
  markDoneOnSend: false,
  holdBack: true,
});

const emit = defineEmits<{
  schedule: [args: { iso: string; abortOnThreadChange: boolean; markCardDoneOnSend: boolean }];
  'update:destination': [destination: OutgoingDestination];
  'update:markDoneOnSend': [markDoneOnSend: boolean];
  'update:holdBack': [holdBack: boolean];
  'update:moment': [moment: CustomMoment | undefined];
  close: [];
}>();

const groupName = useId();

/** A message of its own in a channel has no conversation to watch. In a direct
 *  or group message the whole conversation is, whichever destination is picked. */
const nothingToWatch = computed(
  () =>
    props.options.destination &&
    props.destination === 'channel' &&
    props.channelTarget?.kind === 'channel',
);
// Also off in the box itself: ticked and disabled would promise a check that
// never happens.
const holdsBack = computed(() => props.holdBack && !nothingToWatch.value);

// Sentence-initial: capitalise the lead ("in kanaal" -> "In kanaal").
const channelLabel = computed(() => {
  const parts = channelTargetParts(props.channelTarget);
  // A known channel with no name yet reads as "In het kanaal", not "In kanaal".
  if (!parts || (props.channelTarget?.kind === 'channel' && !parts.name)) return 'In het kanaal';
  const lead = parts.lead.charAt(0).toUpperCase() + parts.lead.slice(1);
  return parts.name ? `${lead} ${parts.name}` : lead;
});

function onDestination(e: Event) {
  emit('update:destination', (e as CustomEvent<{ value: OutgoingDestination }>).detail.value);
}

function isChecked(e: Event) {
  return (e as CustomEvent<{ checked: boolean }>).detail.checked;
}

function handleSelect(iso: string) {
  emit('schedule', {
    iso,
    abortOnThreadChange: props.options.abortOnThreadChange && holdsBack.value,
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
    :moment="moment"
    @update:moment="(m) => emit('update:moment', m)"
    @select="handleSelect"
    @close="emit('close')"
  >
    <template
      v-if="options.destination || options.completion"
      #before
    >
      <nldd-form-field
        v-if="options.destination"
        label="Bestemming"
        :help-text="channelTarget ? undefined : 'Deze kaart heeft geen kanaal'"
      >
        <nldd-radio-button-group
          :name="groupName"
          @change="onDestination"
        >
          <nldd-radio-button-field
            value="thread"
            label="In de thread"
            :checked="destination === 'thread' || undefined"
          />
          <nldd-radio-button-field
            value="channel"
            :label="channelLabel"
            :disabled="!channelTarget || undefined"
            :checked="destination === 'channel' || undefined"
          />
        </nldd-radio-button-group>
      </nldd-form-field>
      <template v-if="options.completion">
        <nldd-divider v-if="options.destination" />
        <nldd-checkbox-field
          :label="completionLabel"
          :checked="markDoneOnSend || undefined"
          @change="(e: Event) => emit('update:markDoneOnSend', isChecked(e))"
        />
      </template>
    </template>

    <template
      v-if="options.abortOnThreadChange"
      #group-before
    >
      <nldd-form-field help-text="Tegengehouden berichten vind je bij Uitgaande post, onder &lsquo;Mislukt&rsquo;">
        <nldd-checkbox-field
          label="Houd tegen als het gesprek verandert"
          :checked="holdsBack || undefined"
          :disabled="nothingToWatch || undefined"
          @change="(e: Event) => emit('update:holdBack', isChecked(e))"
        />
      </nldd-form-field>
    </template>
  </TimePresetPicker>
</template>
