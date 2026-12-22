<!--
  Under the message that roots a thread, in every thread block of a Postvak row:
  fold the replies, see how many are new and when the last one came, follow it.
  The footer Mattermost draws under such a post, so a thread you do not follow -
  which Mattermost never counts as unread - is not invisible in the Postvak.
-->
<script setup lang="ts">
import { computed } from 'vue';

import { formatRelative } from '../../lib/timeFormat';

const props = defineProps<{
  replyCount: number;
  /** Unread replies in it; said out loud because folding hides them. */
  newCount: number;
  lastReplyAt: string | null;
  expanded: boolean;
  pending: boolean;
  failed: boolean;
  following: boolean;
  followBusy: boolean;
  /** Whose message this is, for names that tell two footers apart. */
  author: string;
}>();

const emit = defineEmits<{
  toggle: [];
  follow: [following: boolean];
}>();

const label = computed(() => {
  if (props.pending) return 'Antwoorden laden...';
  if (props.failed) return 'Opnieuw proberen';
  // No count when open: a long thread shows only its last read replies, so
  // the number would not be what the reader sees go.
  if (props.expanded) return 'Verberg antwoorden';
  return `Toon ${props.replyCount} ${props.replyCount === 1 ? 'antwoord' : 'antwoorden'}`;
});

// No return annotation: the literal union is what the nldd-icon prop accepts.
const icon = computed(() => {
  if (props.failed) return 'arrow-clockwise' as const;
  return props.expanded ? ('chevron-up-small' as const) : ('chevron-down-small' as const);
});

const lastReply = computed(() => formatRelative(props.lastReplyAt));
</script>

<template>
  <div
    :class="$style.footer"
    data-testid="thread-footer"
  >
    <button
      type="button"
      :class="$style.action"
      :aria-expanded="failed ? undefined : expanded"
      :aria-busy="pending || undefined"
      data-testid="thread-footer-toggle"
      @click="emit('toggle')"
    >
      <nldd-icon
        :icon="icon"
        size="16"
        aria-hidden="true"
      />
      {{ label }}
    </button>
    <span
      v-if="newCount > 0"
      :class="$style.new"
      data-testid="thread-footer-new"
    >{{ newCount }} nieuw</span>
    <span
      v-if="lastReply"
      :class="$style.meta"
    >Laatste antwoord {{ lastReply }}</span>
    <!-- A plain toggle in the same type as the rest of the line: the NLDD
         toggle button brings a size and a filled state of its own
         (design-system#363). -->
    <button
      type="button"
      :class="$style.action"
      :aria-pressed="following"
      :aria-busy="followBusy || undefined"
      :aria-label="`Antwoorden volgen, van ${author}`"
      data-testid="thread-footer-follow"
      @click="!followBusy && emit('follow', !following)"
    >
      <nldd-icon
        :icon="following ? 'check-mark' : 'plus'"
        size="16"
        aria-hidden="true"
      />
      Antwoorden volgen
    </button>
  </div>
</template>

<style module>
/* It belongs to the message above: pulled up over that message's bottom
   padding, room below, and its first control lined up with the message text
   (MessageItem's padding, avatar column and gap, less the button's own
   padding) rather than with the avatar. Positioned, or the message above -
   itself `position: relative` - paints over the part it overlaps. */
.footer {
  position: relative;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0 var(--primitives-space-4);
  margin-top: calc(-1 * var(--primitives-space-12));
  margin-left: calc(var(--primitives-space-12) + 32px + var(--primitives-space-12) - var(--primitives-space-8));
  padding-bottom: var(--primitives-space-8);
  font-size: var(--primitives-font-size-80);
}

/* An open reply composer sits in between: no padding there to pull over. */
:global([data-composer-row]) + li > .footer {
  margin-top: var(--primitives-space-4);
}

.action {
  display: inline-flex;
  align-items: center;
  gap: var(--primitives-space-4);
  padding: var(--primitives-space-4) var(--primitives-space-8);
  border-radius: var(--primitives-corner-radius-xs);
  color: var(--semantics-links-color);
  --context-content-color: var(--semantics-links-color);
  cursor: pointer;
}
.action:hover {
  background: var(--semantics-buttons-neutral-tinted-background-color);
}

/* Content, not a label: it is what the reader acts on. */
.new {
  padding: var(--primitives-space-4) var(--primitives-space-8);
  font-weight: var(--primitives-font-weight-body-bold);
}

/* The buttons' padding, so the three line up when the line wraps. */
.meta {
  padding: var(--primitives-space-4) var(--primitives-space-8);
  color: var(--semantics-content-secondary-color);
}
</style>
