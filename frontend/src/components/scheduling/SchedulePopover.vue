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
      <template v-if="options.destination">
        <p
          :id="headingId"
          :class="$style.heading"
        >Bestemming</p>
        <nldd-form-field :help-text="channelTarget ? undefined : 'Deze kaart heeft geen kanaal'">
          <nldd-radio-button-group
            :name="groupName"
            :accessible-labeled-by="headingId"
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
      </template>
      <template v-if="options.completion">
        <nldd-divider :class="$style.divider" />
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
      <nldd-form-field help-text="Afgebroken berichten vind je bij Uitgaande post, onder &lsquo;Mislukt&rsquo;">
        <nldd-checkbox-field
          label="Annuleer als de thread verandert"
          :checked="abortOnChange || undefined"
          :disabled="channelDestination || undefined"
          @change="(e: Event) => abortOnChange = isChecked(e)"
        />
      </nldd-form-field>
    </template>
  </TimePresetPicker>
</template>

<style module>
.heading {
  margin: 0;
  color: var(--semantics-content-secondary-color);
  font-size: var(--primitives-font-size-70);
}

/* Out of the slot's inset, as wide as the panel's own dividers. */
.divider {
  margin-inline: calc(var(--primitives-space-16) * -1);
}
</style>
