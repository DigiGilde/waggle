<!--
  Single waiting-post row used by ProblemsSection and the /uitgaande-post
  overview.

  Body shows context for the thread the post replies to (channel, author,
  original-message snippet) so the user can identify what they're queued to
  answer. Clicking the body opens the card modal.

  Action buttons are right-aligned:
    - Edit:       cancel the schedule + load content back into the composer
                  (only on pending state)
    - Send now:   bypass the scheduled time and trigger the runner
    - Cancel:     DELETE the schedule (410 once the runner has claimed it)
    - Open:       failed/cancelled rows: take the message back as a draft,
                  on its card or in the composer (emit open)
    - Resend:     failed/cancelled rows: "Opnieuw verzenden" (emit
                  resend) queues the row itself again, unchanged
    - Dismiss:    failed/cancelled rows: "Verwijderen" (emit dismiss)
                  for a stop the user has seen and lets go

  v-html note: originalHtml is produced by renderSafeMarkdown() which runs
  DOMPurify sanitization. Safe to bind with v-html.
-->
<script setup lang="ts">
import { computed } from 'vue';
import {
  channelTargetFromContent,
  channelTargetFromPost,
  channelTargetLabel,
  channelTargetParts,
} from '../../lib/channelLabel';
import { renderSafeMarkdown } from '../../lib/markdown';
import { formatScheduleLabel, formatTimeUntil } from '../../lib/scheduledTime';
import type { Card, CardContent, ScheduledPost, ScheduledPostState } from '../../types/api';
import AttachmentPreview from '../attachments/AttachmentPreview.vue';
import OwnContentBlock from '../overzicht/OwnContentBlock.vue';

export interface QueuedRowProps {
  post: ScheduledPost;
  /** Card the post replies to. Null when not (or no longer) found. */
  card: Card | null;
  /** That card's live content, for the thread context. Null while it loads or
   *  when the post is gone from Mattermost. */
  cardContent?: CardContent | null;
  /** Show a state tag. Off in the sectioned views, where the section heading
   *  already carries the state; on for the mixed-state outbox page. */
  stateTag?: boolean;
  /** An "Openen" for this row is under way. */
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

const isPending = computed(() => props.post.state === 'scheduled');
const isSending = computed(() => props.post.state === 'sending');
// "Opnieuw" reloads the content into the composer for a fresh schedule.
// Only makes sense for a post that never reached Mattermost.
const canRetry = computed(() => props.post.state === 'failed' || props.post.state === 'cancelled');
// Same pipeline and clamp as the original message above it; a character cut
// here would split a markdown link and show its raw syntax.
const replyHtml = computed(() =>
  props.post.content.trim()
    ? renderSafeMarkdown(
        props.post.content.slice(0, 500),
        undefined,
        props.post.account_id ?? props.card?.account_id,
      )
    : null,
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

// Original MM message rendered through the same markdown pipeline as the cards
// and the message list (emoji shortcodes -> unicode, links opened in a new tab,
// content sanitized). The slice keeps DOMPurify's parse-cost bounded; visual
// truncation to 2 lines lives in CSS.
const originalHtml = computed(() =>
  mmContent.value?.message
    ? renderSafeMarkdown(mmContent.value.message.slice(0, 500), undefined, props.card?.account_id)
    : null,
);

// A card outside the loaded lists degrades to a context-less row; the open
// button then needs a text label instead of the context it normally shows.
const hasContext = computed(() =>
  !!(channelLabel.value || author.value || originalHtml.value || mmContent.value?.attachments?.length),
);
</script>

<template>
  <div
    :class="$style.row"
    :data-state="post.state"
  >
    <div :class="$style.timeCol">
      <nldd-tag
        v-if="stateTag"
        :class="$style.stateTag"
        :color="STATE_LABEL[post.state].color"
        size="sm"
        :text="STATE_LABEL[post.state].text"
      />
      <template v-if="post.scheduled_at">
        <span :class="$style.absolute">{{ formatScheduleLabel(post.scheduled_at) }}</span>
        <span
          v-if="isPending"
          :class="$style.relative"
        >{{ formatTimeUntil(post.scheduled_at) }}</span>
      </template>
    </div>
    <!-- The wrapper's click handler keeps the whole body mouse-clickable;
         keyboard and AT users get the real button, whose click bubbles up.
         The reply lives outside the button on purpose: a button flattens
         descendants for assistive tech and the Antwoord heading would
         disappear. -->
    <div
      :class="[$style.bodyCol, { [$style.clickable]: hasCard }]"
      @click="hasCard && emit('openCard')"
    >
      <!-- No card to open: the stored target is all the context there is. -->
      <span
        v-if="!hasCard"
        :class="$style.context"
      >
        <span :class="$style.channel">{{ targetLabel }}</span>
      </span>
      <button
        v-else
        type="button"
        :class="$style.openBtn"
      >
        <span
          v-if="channelLabel || author"
          :class="$style.context"
        >
          <span
            v-if="channelLabel"
            :class="$style.channel"
          >{{ channelLabel }}</span>
          <span
            v-if="author"
            :class="$style.author"
          >{{ author }}</span>
        </span>
        <!-- eslint-disable vue/no-v-html -- originalHtml is renderSafeMarkdown() output, which runs DOMPurify -->
        <div
          v-if="originalHtml"
          :class="[$style.original, 'wg-prose', 'wg-prose-inline']"
          v-html="originalHtml"
        />
        <!-- eslint-enable vue/no-v-html -->
        <AttachmentPreview
          :attachments="mmContent?.attachments"
          :account-id="card?.account_id"
          :class="$style.attachments"
        />
        <span
          v-if="!hasContext"
          :class="$style.openFallback"
        >Open kaart</span>
      </button>
      <OwnContentBlock :label="ownContentLabel">
        <!-- eslint-disable vue/no-v-html -- replyHtml is renderSafeMarkdown() output, which runs DOMPurify -->
        <div
          v-if="replyHtml"
          :class="[$style.replyText, 'wg-prose', 'wg-prose-inline']"
          v-html="replyHtml"
        />
        <!-- eslint-enable vue/no-v-html -->
        <p
          v-else
          :class="$style.replyText"
        >
          <em :class="$style.replyEmpty">(leeg bericht)</em>
        </p>
      </OwnContentBlock>
      <span
        v-if="post.cancellation_detail"
        :class="$style.detail"
      >
        <strong :class="$style.detailLabel">Probleem:</strong>
        {{ post.cancellation_detail }}
      </span>
      <span
        v-if="post.last_error && post.state === 'failed' && post.last_error !== post.cancellation_detail"
        :class="$style.detail"
      >
        <strong :class="$style.detailLabel">Fout:</strong> {{ post.last_error }}
      </span>
    </div>
    <div :class="[$style.actions, { [$style.actionsStacked]: canRetry }]">
      <span
        v-if="isSending"
        :class="$style.muted"
      >Wordt nu verzonden...</span>
      <template v-if="isPending">
        <nldd-icon-button
          v-if="hasCard"
          size="sm"
          variant="neutral-transparent"
          icon="pencil"
          accessible-label="Bewerken (annuleert planning + zet als concept klaar in de kaart)"
          @click="emit('edit')"
        />
        <nldd-icon-button
          size="sm"
          variant="neutral-transparent"
          icon="media-forward-end"
          accessible-label="Verzend nu"
          @click="emit('sendNow')"
        />
        <nldd-icon-button
          :class="$style.danger"
          size="sm"
          variant="neutral-transparent"
          icon="trash"
          accessible-label="Annuleren"
          @click="emit('cancel')"
        />
      </template>
      <nldd-tooltip
        v-if="canRetry"
        text="Zet het bericht terug als concept om het te lezen of aan te passen"
      >
        <button
          type="button"
          :class="$style.btn"
          :disabled="opening"
          @click="emit('open')"
        >
          <nldd-icon
            name="pencil"
            size="16"
          />
          <span :class="$style.btnLabel">Openen</span>
        </button>
      </nldd-tooltip>
      <nldd-tooltip
        v-if="canRetry"
        text="Verstuur het bericht ongewijzigd opnieuw"
      >
        <button
          type="button"
          :class="$style.btn"
          @click="emit('resend')"
        >
          <nldd-icon
            name="arrow-clockwise"
            size="16"
          />
          <span :class="$style.btnLabel">Opnieuw verzenden</span>
        </button>
      </nldd-tooltip>
      <nldd-tooltip
        v-if="canRetry"
        text="Haal het bericht weg zonder het te versturen"
      >
        <button
          type="button"
          :class="[$style.btn, $style.danger]"
          @click="emit('dismiss')"
        >
          <nldd-icon
            name="trash"
            size="16"
          />
          <span :class="$style.btnLabel">Verwijderen</span>
        </button>
      </nldd-tooltip>
    </div>
  </div>
</template>

<style module>
.row {
  display: grid;
  grid-template-columns: minmax(160px, auto) 1fr auto;
  align-items: flex-start;
  gap: var(--primitives-space-12);
  padding: var(--primitives-space-8) var(--primitives-space-12);
  border-radius: var(--primitives-corner-radius-sm);
  background: var(--semantics-surfaces-base-background-color);
  border: 1px solid var(--semantics-dividers-color);
}

/* A tinted surface (not whole-row opacity) marks a dead row: fading the row
   dropped the "Probleem:"/"Fout:" text below the WCAG-AA 4.5:1 contrast
   minimum, on exactly the rows where the failure reason must be readable. */
.row[data-state="cancelled"],
.row[data-state="failed"] {
  background: var(--semantics-surfaces-tinted-background-color);
}

/* Narrow screens: the fixed 3-column grid squeezes the body and pushes the
   action buttons off-edge. Stack into one column instead — time as a compact
   header, body full-width, actions below. */
@media (max-width: 700px) {
  .row {
    grid-template-columns: 1fr;
    gap: var(--primitives-space-8);
  }
  .timeCol {
    flex-direction: row;
    flex-wrap: wrap;
    align-items: baseline;
    gap: var(--primitives-space-8);
  }
}

.timeCol {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.stateTag {
  align-self: flex-start;
}

.absolute {
  font-size: var(--primitives-font-size-90);
  color: var(--semantics-content-color);
}

.relative {
  font-size: var(--primitives-font-size-80);
  color: var(--semantics-content-secondary-color);
}

.bodyCol {
  display: flex;
  flex-direction: column;
  gap: var(--primitives-space-8);
  /* A grid item's automatic minimum is its min-content width, which a long
     unbreakable link would otherwise push past the row edge. */
  min-width: 0;
}

/* Only card rows open a modal; a new-message row is not clickable. */
.clickable {
  cursor: pointer;
}

.openBtn {
  display: flex;
  flex-direction: column;
  gap: 4px;
  /* Reset button defaults to look like text. */
  appearance: none;
  background: transparent;
  border: 0;
  text-align: left;
  padding: 0;
  font: inherit;
  color: inherit;
  cursor: pointer;
  border-radius: var(--primitives-corner-radius-xs);
}

.openBtn:hover {
  color: var(--semantics-links-color);
}

.openFallback {
  color: var(--semantics-content-secondary-color);
  font-size: var(--primitives-font-size-80);
}

.context {
  display: inline-flex;
  align-items: baseline;
  gap: var(--primitives-space-8);
  font-size: var(--primitives-font-size-80);
  color: var(--semantics-content-secondary-color);
}

.channel {
  font-weight: var(--primitives-font-weight-body-bold);
}

.author::before {
  content: '·';
  margin-right: var(--primitives-space-8);
  color: var(--semantics-content-secondary-color);
}

.original {
  line-height: 1.4;
  color: var(--semantics-content-secondary-color);
  font-style: italic;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

/* The HTML we get out of renderSafeMarkdown wraps text in <p>; flatten
   margins so the line-clamp clip is consistent and the chip fits the row. */
/* List items must inline too, or they stay display:list-item inside the
   -webkit-box clamp and stack on top of each other. A separator keeps them
   readable once flattened onto one line. */
/* Spacing-only wrapper; visual styling lives in AttachmentPreview. */
.attachments {
  margin-top: 4px;
  display: flex;
  flex-direction: column;
  gap: var(--primitives-space-4);
}

.replyText {
  margin: 0;
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.replyEmpty {
  color: var(--semantics-content-secondary-color);
}

.detail {
  color: var(--semantics-content-secondary-color);
}

.detailLabel {
  color: var(--semantics-content-critical-color);
  font-weight: var(--primitives-font-weight-body-bold);
}

.actions {
  display: flex;
  gap: var(--primitives-space-4);
  align-items: center;
}

/* :host is inline-block, so it builds a line box around the 32px control and the
   button renders 1px taller than it is. Same reason as in CardRow. */
.actions > nldd-icon-button {
  display: flex;
}

.actionsStacked {
  flex-direction: column;
  align-items: stretch;
}

.btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  min-width: 28px;
  height: 28px;
  padding: 0 8px;
  border: 0;
  background: transparent;
  border-radius: var(--primitives-corner-radius-xs);
  color: var(--semantics-content-secondary-color);
  font-family: inherit;
}

.btnLabel {
  font-weight: var(--primitives-font-weight-body-medium);
}

.btn:hover:not(:disabled) {
  background: var(--semantics-buttons-neutral-tinted-background-color);
  color: var(--semantics-content-color);
}

.btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

/* A document rule cannot reach the shadow root, so the red-on-hover comes from
   the component's own token instead. Resting stays neutral: critical-transparent
   would paint the trash red at rest, which it never was. */
.danger:hover {
  --semantics-buttons-neutral-transparent-is-hovered-content-color: var(--semantics-content-critical-color);
}

.btn.danger:hover:not(:disabled) {
  color: var(--semantics-content-critical-color);
}

.muted {
  font-size: var(--primitives-font-size-70);
  color: var(--semantics-content-secondary-color);
  font-style: italic;
}
</style>
