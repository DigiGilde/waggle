<!--
  Single waiting-post row used by QueuedSection and ProblemsSection.

  Body shows context for the thread the post replies to (channel, author,
  original-message snippet) so the user can identify what they're queued to
  answer. Clicking the body opens the card modal.

  Action buttons are right-aligned:
    - Edit:       cancel the schedule + load content back into the composer
                  (only on pending state)
    - Send now:   bypass the scheduled time and trigger the runner
    - Cancel:     DELETE the schedule (410 once the runner has claimed it)

  v-html note: originalHtml is produced by renderSafeMarkdown() which runs
  DOMPurify sanitization. Safe to bind with v-html.
-->
<script setup lang="ts">
import { computed } from 'vue';
import { renderSafeMarkdown } from '../../lib/markdown';
import { formatScheduleLabel, formatTimeUntil } from '../../lib/scheduledTime';
import type { Card, MattermostSourceData, ScheduledPost } from '../../types/api';
import AttachmentPreview from '../attachments/AttachmentPreview.vue';

export interface QueuedRowProps {
  post: ScheduledPost;
  /** Card the post replies to. Null when not (or no longer) found. */
  card: Card | null;
}

const props = defineProps<QueuedRowProps>();

const emit = defineEmits<{
  cancel: [];
  sendNow: [];
  edit: [];
  openCard: [];
}>();

const isPending = computed(() => props.post.state === 'scheduled');
const isSending = computed(() => props.post.state === 'sending');
const snippet = computed(() =>
  props.post.content.slice(0, 120) + (props.post.content.length > 120 ? '…' : ''),
);

// Context for the original MM thread this reply targets.
const mmData = computed<MattermostSourceData | null>(() =>
  props.card?.source === 'mattermost' ? (props.card.source_data as MattermostSourceData) : null,
);

const channelLabel = computed(() => formatChannelLabel(mmData.value));

// Author shown as a separate chip for non-DM channels only; for DMs the
// channel-label is already "@username" and the name would be redundant.
const author = computed(() =>
  mmData.value && mmData.value.channel_type !== 'D'
    ? mmData.value.author_display_name || mmData.value.author_username || null
    : null,
);

// Original MM message rendered through the same markdown pipeline as
// CardView and ThreadView (emoji shortcodes -> unicode, links opened in
// a new tab, content sanitized). The slice keeps DOMPurify's parse-cost
// bounded; visual truncation to 2 lines lives in CSS.
const originalHtml = computed(() =>
  mmData.value?.message
    ? renderSafeMarkdown(mmData.value.message.slice(0, 500), undefined, props.card?.account_id)
    : null,
);

/**
 * Channel label matching CardView and the modal title:
 *   - 'D' (direct):    "@author_username"
 *   - 'G' (group DM):  display-name (or "Groepsgesprek" fallback)
 *   - other (O / P):   "# channelname"  (no visual distinction between
 *                       open and private; mirrors CardView's #channel_name)
 */
function formatChannelLabel(data: MattermostSourceData | null): string | null {
  if (!data) return null;
  const type = data.channel_type;
  const display = data.channel_display_name?.trim() || '';
  const name = data.channel_name?.trim() || '';
  if (type === 'D') {
    const username = data.author_username?.trim();
    return username ? `@${username}` : 'Direct bericht';
  }
  if (type === 'G') {
    return display || 'Groepsgesprek';
  }
  const text = display || name;
  return text ? `# ${text}` : null;
}
</script>

<template>
  <div :class="$style.row" :data-state="post.state">
    <div :class="$style.timeCol">
      <template v-if="post.scheduled_at">
        <span :class="$style.absolute">{{ formatScheduleLabel(post.scheduled_at) }}</span>
        <span v-if="isPending" :class="$style.relative">{{ formatTimeUntil(post.scheduled_at) }}</span>
      </template>
    </div>
    <button
      type="button"
      :class="$style.bodyCol"
      :title="'Open kaart'"
      @click="emit('openCard')"
    >
      <span v-if="channelLabel || author" :class="$style.context">
        <span v-if="channelLabel" :class="$style.channel">{{ channelLabel }}</span>
        <span v-if="author" :class="$style.author">{{ author }}</span>
      </span>
      <!-- v-html is safe: content from renderSafeMarkdown which runs DOMPurify -->
      <div
        v-if="originalHtml"
        :class="$style.original"
        v-html="originalHtml"
      />
      <AttachmentPreview
        :attachments="mmData?.attachments"
        :account-id="card?.account_id"
        :class="$style.attachments"
      />
      <span :class="$style.snippet">
        <strong>Antwoord:</strong>
        <template v-if="snippet"> {{ snippet }}</template>
        <em v-else>(leeg bericht)</em>
      </span>
      <span v-if="post.cancellation_detail" :class="$style.detail">
        <strong :class="$style.detailLabel">Probleem:</strong>
        {{ post.cancellation_detail }}
      </span>
      <span
        v-if="post.last_error && post.state === 'failed' && post.last_error !== post.cancellation_detail"
        :class="$style.detail"
      >
        <strong :class="$style.detailLabel">Fout:</strong> {{ post.last_error }}
      </span>
    </button>
    <div :class="$style.actions">
      <span v-if="isSending" :class="$style.muted">Wordt nu verzonden...</span>
      <template v-if="isPending">
        <button
          type="button"
          :class="$style.btn"
          title="Bewerken (annuleert planning + zet als concept klaar in de kaart)"
          @click="emit('edit')"
        >
          <nldd-icon name="pencil" size="16" />
        </button>
        <button
          type="button"
          :class="$style.btn"
          title="Verzend nu"
          @click="emit('sendNow')"
        >
          <nldd-icon name="clock-arrow-counter-clockwise" size="16" />
        </button>
        <button
          type="button"
          :class="[$style.btn, $style.btnDanger]"
          title="Annuleren"
          @click="emit('cancel')"
        >
          <nldd-icon name="trash" size="16" />
        </button>
      </template>
      <button
        v-if="!isPending && !isSending"
        type="button"
        :class="$style.btn"
        title="Opnieuw proberen (laad de tekst terug in de composer om opnieuw in te plannen)"
        @click="emit('edit')"
      >
        <nldd-icon name="arrow-2-counter-clockwise" size="16" />
        <span :class="$style.btnLabel">Opnieuw</span>
      </button>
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

.row[data-state="cancelled"],
.row[data-state="failed"] {
  opacity: 0.6;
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

.bodyCol:hover {
  color: var(--semantics-links-color);
}

.bodyCol:focus-visible {
  outline: 2px solid var(--semantics-links-color);
  outline-offset: 2px;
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
.original :global(p) {
  margin: 0;
  display: inline;
}
.original :global(p + p)::before {
  content: ' ';
}
.original :global(a) {
  color: var(--semantics-links-color);
  text-decoration: underline;
}
.original :global(code) {
  font-family: var(--font-mono);
  font-size: 0.95em;
  background: var(--semantics-buttons-neutral-tinted-background-color);
  padding: 0 4px;
  border-radius: var(--primitives-corner-radius-xs);
}
.original :global(pre),
.original :global(blockquote),
.original :global(ul),
.original :global(ol) {
  margin: 0;
  display: inline;
}
/* List items must inline too, or they stay display:list-item inside the
   -webkit-box clamp and stack on top of each other. A separator keeps them
   readable once flattened onto one line. */
.original :global(li) {
  display: inline;
}
.original :global(li + li)::before {
  content: ' · ';
}
.original :global(img) {
  display: none; /* preview is bedoeld als inline-tekst, geen grote inline-image */
}

/* Spacing-only wrapper; visual styling lives in AttachmentPreview. */
.attachments {
  margin-top: 4px;
  display: flex;
  flex-direction: column;
  gap: var(--primitives-space-4);
}

.snippet {
  color: var(--semantics-content-color);
  line-height: 1.4;
}

.snippet strong {
  font-weight: var(--primitives-font-weight-body-bold);
  color: var(--semantics-content-secondary-color);
  font-size: var(--primitives-font-size-80);
  margin-right: var(--primitives-space-4);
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
  cursor: pointer;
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

.btnDanger:hover:not(:disabled) {
  color: var(--semantics-content-critical-color);
}

.muted {
  font-size: var(--primitives-font-size-70);
  color: var(--semantics-content-secondary-color);
  font-style: italic;
}
</style>
