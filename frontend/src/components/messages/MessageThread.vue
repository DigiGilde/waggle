<!--
  A message with its thread as one block: the message itself, the footer that
  folds and follows the replies, and the replies while it stands open.

  Without a block it is a message nobody answered yet, in the same elements:
  its first reply then does not mount it again, which would lose an open
  composer under it and the focus with it.
-->
<script setup lang="ts">
import { computed, ref } from 'vue';

import type { useStreamMessages } from '../../composables/useStreamMessages';
import { authorName } from '../../lib/messageAuthor';
import type { ThreadBlock } from '../../lib/threadBlocks';
import type { StreamItem } from '../../lib/unreadStream';
import StreamMessage from '../postvak/StreamMessage.vue';
import ThreadFooter from '../postvak/ThreadFooter.vue';
import MessageList from './MessageList.vue';

type Stream = ReturnType<typeof useStreamMessages>;

const props = defineProps<{
  /** The thread's own message. Null when Mattermost no longer has it. */
  root: StreamItem | null;
  block: ThreadBlock | null;
  /** The replies to draw, oldest first. */
  replies: StreamItem[];
  followBusy: boolean;
  messageBindings: Stream['messageBindings'];
  registerMessage: Stream['registerMessage'];
}>();

const emit = defineEmits<{ toggle: [block: ThreadBlock]; follow: [block: ThreadBlock, following: boolean] }>();

defineSlots<{
  /** Between the footer and the replies. */
  'before-replies'?: () => unknown;
  'before-reply'?: (slotProps: { reply: StreamItem }) => unknown;
  'after-replies'?: () => unknown;
}>();

const author = computed(() => (props.root ? authorName(props.root.msg) : 'onbekend'));

// Holds on to its message: Vue calls it once more after that message is gone.
const registerRoot = computed(() => {
  const { root } = props;
  return root ? (el: unknown) => props.registerMessage(root, el) : undefined;
});

const box = ref<HTMLElement | null>(null);
defineExpose({ box: () => box.value });
</script>

<template>
  <li
    :class="block ? [$style.thread, block.open ? $style.threadOpen : ''] : $style.plain"
    :data-thread-id="block?.rootId"
    :data-testid="block ? 'thread-block' : undefined"
  >
    <!-- Named on the box, not on the list item: an <li> with a role of its own
         stops being one, and takes the list with it. -->
    <nldd-box
      ref="box"
      :role="block ? 'group' : undefined"
      :tabindex="block ? -1 : undefined"
      :aria-label="block ? `Antwoorden op het bericht van ${author}` : undefined"
    >
      <!-- A message on its own is not a list of one. -->
      <MessageList :role="block ? undefined : 'presentation'">
        <StreamMessage
          v-if="root"
          :ref="registerRoot"
          v-bind="messageBindings(root)"
        />
        <template v-if="block">
          <li>
            <ThreadFooter
              :reply-count="block.replyCount"
              :new-count="block.newCount"
              :last-reply-at="block.lastReplyAt"
              :expanded="block.open"
              :pending="block.pending"
              :failed="block.failed"
              :following="block.following"
              :follow-busy="followBusy"
              :author="author"
              @toggle="emit('toggle', block)"
              @follow="emit('follow', block, $event)"
            />
          </li>
          <slot name="before-replies" />
          <template
            v-for="reply in replies"
            :key="reply.msg.post_id"
          >
            <slot
              name="before-reply"
              :reply="reply"
            />
            <StreamMessage
              :ref="(el) => registerMessage(reply, el)"
              v-bind="messageBindings(reply)"
              indented
            />
          </template>
          <slot name="after-replies" />
        </template>
      </MessageList>
    </nldd-box>
  </li>
</template>

<style module>
/* A thread reads as one unit, the way ChannelContextView draws a nested one:
   open, the whole block sits in an nldd-box - tinted, an inset ring and no
   padding, so opening moves nothing. Folded, or around a message without
   replies, the box stays but draws nothing: swapping it for a plain element
   would remount the message and lose an open composer under it. */
.plain nldd-box,
.thread:not(.threadOpen) nldd-box {
  --_box-background-color: transparent;
  --_box-highlight-border-width: 0;
}

/* Two blocks in a row would otherwise read as one. Keyed on the block above,
   so folding a block never moves its own message - only what is below it. */
.threadOpen + .thread {
  margin-top: var(--primitives-space-8);
}

/* MessageItem paints its own base background, which would hide the block. */
.threadOpen li {
  background: transparent;
}

/* Everything under the root hangs on the axis of its text: MessageItem's
   padding, avatar column and gap. The replies' avatars start there instead of
   at MessageItem's own 20px indent, and the footer lines up with them. */
.threadOpen li[data-indented='true'] {
  margin-left: calc(32px + var(--primitives-space-12));
}

/* MessageItem drops the reply indent below 640px, and the replies follow it. */
@media (max-width: 640px) {
  .threadOpen li[data-indented='true'] {
    margin-left: 0;
  }

  /* Open, the block hangs outside the text, so opening it still moves nothing. */
  .threadOpen nldd-box {
    width: auto;
    margin-inline: calc(-1 * var(--primitives-space-8));
  }

  .threadOpen nldd-box > * {
    margin-inline: var(--primitives-space-8);
  }
}
</style>
