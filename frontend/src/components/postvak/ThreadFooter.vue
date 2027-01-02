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

const lastReply = computed(() => formatRelative(props.lastReplyAt));

function onFollow(e: Event) {
  // Cancelled: `following` sets the state, not the button itself.
  e.preventDefault();
  if (!props.followBusy) emit('follow', !props.following);
}
</script>

<template>
  <div
    :class="$style.footer"
    data-testid="thread-footer"
  >
    <nldd-button
      :class="$style.toggle"
      size="xs"
      appearance="accent-transparent"
      :start-icon="failed ? 'arrow-clockwise' : expanded ? 'chevron-up-small' : 'chevron-down-small'"
      :expanded="(!failed && expanded) || undefined"
      :text="label"
      data-testid="thread-footer-toggle"
      @click="emit('toggle')"
    />
    <span
      v-if="newCount > 0"
      :class="$style.new"
      data-testid="thread-footer-new"
    >{{ newCount }} nieuw</span>
    <span
      v-if="lastReply"
      :class="$style.meta"
    >Laatste antwoord {{ lastReply }}</span>
    <nldd-toggle-button
      :class="$style.follow"
      size="xs"
      appearance="accent-transparent"
      icon="plus"
      selected-icon="check-mark"
      text="Antwoorden volgen"
      :accessible-label="`Antwoorden volgen, van ${author}`"
      :selected="following || undefined"
      data-testid="thread-footer-follow"
      @change="onFollow"
    />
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

/* An xs button pads 4px, the rest of the line 8px. */
.toggle,
.follow {
  margin-left: var(--primitives-space-4);
  border-radius: var(--semantics-controls-xs-corner-radius);
}
/* A transparent NLDD button has no hover fill of its own. */
.toggle:hover,
.follow:hover {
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

/* MessageItem puts the text at the edge of the page here. */
@media (max-width: 640px) {
  .footer { margin-left: calc(-1 * var(--primitives-space-8)); }
}
</style>
