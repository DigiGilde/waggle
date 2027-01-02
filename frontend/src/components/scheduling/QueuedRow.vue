<!--
  Single waiting-post row used by ProblemsSection and the /uitgaande-post
  overview.

  Body shows context for the thread the post replies to (channel, author,
  original-message snippet) so the user can identify what they're queued to
  answer. Clicking the row opens the card.

  Actions, below the message:
    - Edit:       change text, attachments and time in place
    - Send now:   bypass the scheduled time and trigger the runner
    - Cancel:     DELETE the schedule (410 once the runner has claimed it)
    - Open:       failed/cancelled rows: take the message back as a draft,
                  on its card or in the composer (emit open)
    - Resend:     failed/cancelled rows: "Opnieuw verzenden" (emit
                  resend) queues the row itself again, unchanged. Reads
                  "Toch verzenden" on a row held back by its conversation
    - Dismiss:    failed/cancelled rows: "Niet verzenden" (emit dismiss)
                  for a stop the user has seen and lets go
-->
<script setup lang="ts">
import { computed } from 'vue';
import {
  channelTargetFromContent,
  channelTargetFromPost,
  channelTargetLabel,
  channelTargetParts,
} from '../../lib/channelLabel';
import { ACTION_ICON } from '../../lib/cardIcons';
import { useNow } from '../../composables/useNow';
import { isForgottenEdit } from '../../lib/editHold';
import { scheduleLine } from '../../lib/scheduledTime';
import { sendProgressNote } from '../../lib/sendProgress';
import type { Card, CardContent, ScheduledPost, ScheduledPostState } from '../../types/api';
import AttachmentPreview from '../attachments/AttachmentPreview.vue';
import MmMessagePreview from '../cards/MmMessagePreview.vue';
import OwnContentBlock from '../overzicht/OwnContentBlock.vue';
import ExpandableMessage from './ExpandableMessage.vue';
import WaitingPostActions from './WaitingPostActions.vue';

export interface QueuedRowProps {
  post: ScheduledPost;
  /** Card the post replies to. Null when not (or no longer) found. */
  card: Card | null;
  /** That card's live content, for the thread context. Null while it loads or
   *  when the post is gone from Mattermost. */
  cardContent?: CardContent | null;
  /** Show a state tag. Off where the heading above the list already carries the
   *  state. */
  stateTag?: boolean;
  /** A "Bewerken" of this stopped row is under way. */
  opening?: boolean;
}

const STATE_LABEL: Record<
  ScheduledPostState,
  { text: string; color: 'neutral' | 'success' | 'warning' | 'critical' }
> = {
  draft: { text: 'Concept', color: 'neutral' },
  scheduled: { text: 'Ingepland', color: 'neutral' },
  sending: { text: 'Wordt verzonden', color: 'neutral' },
  sent: { text: 'Verzonden', color: 'success' },
  cancelled: { text: 'Afgebroken', color: 'warning' },
  failed: { text: 'Mislukt', color: 'critical' },
};

const props = defineProps<QueuedRowProps>();

const emit = defineEmits<{
  cancel: [];
  sendNow: [];
  edit: [];
  openCard: [];
  open: [];
  resend: [];
  dismiss: [];
}>();

const now = useNow();
const forgottenEdit = computed(() => isForgottenEdit(props.post, now.value));
const progressNote = computed(() => sendProgressNote(props.post, now.value));

const isPending = computed(() => props.post.state === 'scheduled');
const isSending = computed(() => props.post.state === 'sending');
// Only a post that never reached Mattermost can be taken back or sent again.
const canRetry = computed(() => props.post.state === 'failed' || props.post.state === 'cancelled');

// Held back because the conversation moved on: nothing went wrong, the user decides.
const isHeldBack = computed(
  () => props.post.state === 'cancelled' && props.post.cancellation_reason === 'thread_changed',
);
const stateLabel = computed(() =>
  isHeldBack.value
    ? { text: 'Tegengehouden', color: 'warning' as const }
    : STATE_LABEL[props.post.state],
);

// Three kinds of row, and card_id alone tells only two of them apart. A
// card-less row that carries a thread root is a Postvak reply (WDR-0011): no
// card to open, but an answer all the same.
const hasCard = computed(() => props.post.card_id !== null);
const isCardLessReply = computed(() => !hasCard.value && !!props.post.root_id);
// A new-message row is composed outside any saved card and answers nothing, so
// it shows its stored target instead of card context.
const isNewMessage = computed(() => !hasCard.value && !isCardLessReply.value);

// A card row whose reply was aimed at the channel lands there, not in the thread.
const toChannel = computed(() => props.post.destination === 'channel');

// New-message context span: compact form (no preposition), same as the
// card-based channel chip below. A new-message row carries its own labels.
const targetLabel = computed(() => channelTargetLabel(channelTargetFromPost(props.post)));

// Context for the original MM thread this reply targets: the channel slug is
// on the card, everything else comes with the content query.
const mmContent = computed<CardContent | null>(() =>
  props.card?.source === 'mattermost' ? props.cardContent ?? null : null,
);

// A card row stores no channel of its own - it routes on its card at send time -
// so its label is rebuilt from the card.
const cardTarget = computed(() =>
  props.card?.source === 'mattermost'
    ? channelTargetFromContent(mmContent.value, props.card.source_data.channel_name)
    : null,
);

const channelLabel = computed(() => channelTargetLabel(cardTarget.value));

const ownContentLabel = computed(() => {
  if (isNewMessage.value) return 'Bericht';
  if (!toChannel.value) return 'Antwoord';
  // A card-less reply routes on its own stored channel; a card row on its card.
  const parts = channelTargetParts(
    hasCard.value ? cardTarget.value : channelTargetFromPost(props.post),
  );
  if (!parts) return 'Bericht in het kanaal';
  return parts.name ? `Bericht ${parts.lead} ${parts.name}` : `Bericht ${parts.lead}`;
});

// Author shown as a separate chip for non-DM channels only; for DMs the
// channel-label is already "@username" and the name would be redundant.
const author = computed(() =>
  mmContent.value && mmContent.value.channel_type !== 'D'
    ? mmContent.value.author_display_name || mmContent.value.author_username || null
    : null,
);

const openLabel = computed(() => {
  const context = [channelLabel.value, author.value].filter(Boolean).join(', ');
  return context ? `Open kaart: ${context}` : 'Open kaart';
});

// The lifted actions and links bubble here too; only the overlay button's
// click arrives with the card itself as its target.
function onCardClick(e: MouseEvent) {
  if (hasCard.value && e.target === e.currentTarget) emit('openCard');
}
</script>

<template>
  <nldd-card
    :class="$style.card"
    :data-state="post.state"
    :data-row-id="hasCard ? post.id : undefined"
    :background="canRetry ? 'tinted' : 'base'"
    :button="hasCard || undefined"
    :accessible-label="hasCard ? openLabel : undefined"
    @click="onCardClick"
  >
    <nldd-container
      :class="$style.row"
      padding="12"
      sm-padding-inline="8"
      gap="8"
    >
      <nldd-container
        layout="row"
        gap="8"
        vertical-alignment="center"
      >
        <nldd-tag
          v-if="stateTag"
          :color="stateLabel.color"
          size="sm"
          :text="stateLabel.text"
        />
        <nldd-text
          v-if="post.scheduled_at"
          size="sm"
          color="secondary"
          :text="scheduleLine(post)"
        />
      </nldd-container>
      <nldd-text
        size="sm"
        color="secondary"
      >
        <!-- No card to open: the stored target is all the context there is. -->
        <p v-if="!hasCard">
          <strong>{{ targetLabel }}</strong>
        </p>
        <p v-else-if="channelLabel || author">
          <strong v-if="channelLabel">{{ channelLabel }}</strong>
          <template v-if="channelLabel && author"> · </template>
          <template v-if="author">{{ author }}</template>
        </p>
        <p v-else>Open kaart</p>
      </nldd-text>
      <template v-if="hasCard">
        <MmMessagePreview
          v-if="mmContent?.message && card?.source === 'mattermost'"
          :class="[$style.original, 'wg-prose', 'wg-prose-inline']"
          :message="mmContent.message"
          :account-id="card.account_id"
          :channel-id="card.source_data.channel_id"
        />
        <AttachmentPreview
          :attachments="mmContent?.attachments"
          :account-id="card?.account_id"
        />
      </template>
      <OwnContentBlock :label="ownContentLabel">
        <ExpandableMessage
          v-if="post.content.trim()"
          :post-id="post.id"
          :source="post.content"
          :account-id="post.account_id ?? card?.account_id"
        />
        <nldd-text v-else>
          <p><em>(leeg bericht)</em></p>
        </nldd-text>
      </OwnContentBlock>
      <nldd-text
        v-if="forgottenEdit"
        data-test="forgotten-edit"
      >
        <p><strong>Let op:</strong> Wacht op een bewerking die nog openstaat. Sla die op of annuleer hem.</p>
      </nldd-text>
      <nldd-text
        v-if="progressNote"
        data-test="send-progress"
        :text="progressNote"
      />
      <nldd-text
        v-else-if="isSending"
        size="sm"
        color="secondary"
        text="Wordt nu verzonden..."
      />
      <nldd-text
        v-if="post.cancellation_detail"
        :color="isHeldBack ? undefined : 'critical'"
      >
        <p><strong>{{ isHeldBack ? 'Tegengehouden:' : 'Probleem:' }}</strong> {{ post.cancellation_detail }}</p>
      </nldd-text>
      <nldd-text
        v-if="post.last_error && post.state === 'failed' && post.last_error !== post.cancellation_detail"
        color="critical"
      >
        <p><strong>Fout:</strong> {{ post.last_error }}</p>
      </nldd-text>
      <WaitingPostActions
        v-if="isPending"
        :class="$style.lifted"
        @edit="emit('edit')"
        @send-now="emit('sendNow')"
        @cancel="emit('cancel')"
      />
      <nldd-container
        v-else-if="canRetry"
        :class="$style.lifted"
        layout="wrap"
        width="fit-content"
        gap="4"
      >
        <nldd-tooltip text="Zet het bericht terug als concept om het te lezen of aan te passen">
          <nldd-button
            size="sm"
            appearance="neutral-transparent"
            :start-icon="ACTION_ICON.edit"
            text="Bewerken"
            :disabled="opening || undefined"
            @click="emit('open')"
          />
        </nldd-tooltip>
        <nldd-tooltip :text="isHeldBack ? 'Verstuur het bericht nu, ongewijzigd' : 'Verstuur het bericht ongewijzigd opnieuw'">
          <nldd-button
            size="sm"
            appearance="neutral-transparent"
            :start-icon="ACTION_ICON.resend"
            :text="isHeldBack ? 'Toch verzenden' : 'Opnieuw verzenden'"
            @click="emit('resend')"
          />
        </nldd-tooltip>
        <nldd-tooltip text="Haal het bericht weg zonder het te versturen">
          <nldd-button
            size="sm"
            appearance="neutral-transparent"
            :start-icon="ACTION_ICON.delete"
            text="Niet verzenden"
            @click="emit('dismiss')"
          />
        </nldd-tooltip>
      </nldd-container>
    </nldd-container>
  </nldd-card>
</template>

<style module>
/* NLDD asks this of a control inside a clickable card: it has to sit above the
   card's overlay button. */
.row a,
.lifted {
  position: relative;
  z-index: 1;
}

/* NLDD has no way to cut a text off after a number of lines. */
.original {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

/* A row on a phone, like CardShell. */
@media (max-width: 640px) {
  .card {
    --_card-background-color: transparent;
    --_card-highlight-border-width: 0;
    width: auto;
    margin-inline: calc(-1 * var(--primitives-space-8));
  }
}
</style>
