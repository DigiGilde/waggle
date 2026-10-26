<!--
  A Postvak reply reopened from Concepten. The row it was typed in may be gone -
  its message read - so the thread comes along as context, and the composer is
  the same one the Postvak draws, on exactly this concept.
-->
<script setup lang="ts">
import { computed } from 'vue';

import { useUnreadThreadPosts } from '../../api/unread';
import { useImageLightbox } from '../../composables/useImageLightbox';
import { channelTargetFromPost } from '../../lib/channelLabel';
import type { ChannelType, Draft } from '../../types/api';
import Modal from '../Modal.vue';
import ImageLightbox from '../cards/ImageLightbox.vue';
import MessageItem from '../cards/MessageItem.vue';
import ReplyComposer from '../composer/ReplyComposer.vue';
import { postvakReactionTarget } from '../composer/reactionTarget';
import { postReplyTarget } from '../composer/replyTarget';

const props = defineProps<{
  /** A Postvak reply concept: account, channel and thread are set. */
  draft: Draft & { account_id: string; channel_id: string; root_id: string };
  onClose: () => void;
}>();

const accountId = props.draft.account_id;
const channelId = props.draft.channel_id;
const rootId = props.draft.root_id;

const thread = useUnreadThreadPosts(accountId, channelId, [rootId]);
const messages = computed(() => thread.value.threads[0]?.messages ?? []);
const currentUser = computed(() => thread.value.threads[0]?.current_user ?? null);

const channelTarget = channelTargetFromPost({
  channel_type: props.draft.channel_type as ChannelType | null,
  channel_display_name: props.draft.channel_display_name,
  team_display_name: props.draft.team_display_name,
});

const title = channelTarget.name
  ? channelTarget.kind === 'channel'
    ? `Antwoord in ${channelTarget.name}`
    : `Antwoord aan ${channelTarget.name}`
  : 'Antwoord';

const target = postReplyTarget({
  accountId,
  channelId,
  // A reply to the thread's own message lands in that thread.
  postId: rootId,
  authorName: channelTarget.name || 'dit bericht',
  channelTarget,
  threadId: rootId,
  draftId: props.draft.id,
  draft: {
    rootId,
    channelType: props.draft.channel_type ?? null,
    channelDisplayName: props.draft.channel_display_name ?? null,
    teamDisplayName: props.draft.team_display_name ?? null,
  },
});

const reactionTarget = postvakReactionTarget(accountId, channelId);
const {
  isOpen: lightboxOpen,
  currentImage,
  position: lightboxPosition,
  openImages,
  next: lightboxNext,
  prev: lightboxPrev,
  close: closeLightbox,
} = useImageLightbox();
</script>

<template>
  <Modal
    size="lg"
    :title="title"
    @close="onClose"
  >
    <nldd-container
      layout="stack"
      gap="16"
    >
      <nldd-activity-indicator
        v-if="thread.isLoading"
        show-text
        text="Draad laden..."
      />
      <nldd-banner
        v-else-if="thread.failedCount > 0"
        variant="warning"
        text="De draad laden is mislukt."
        supporting-text="Je antwoord kun je nog wel afmaken."
      >
        <nldd-button
          slot="actions"
          appearance="secondary"
          text="Opnieuw proberen"
          @click="thread.refetch"
        />
      </nldd-banner>
      <ul
        v-else
        :class="$style.thread"
        aria-label="Draad"
      >
        <MessageItem
          v-for="(msg, i) in messages"
          :key="msg.post_id"
          :msg="msg"
          :target="reactionTarget"
          :account-id="accountId"
          :mentions="{}"
          :current-user="currentUser"
          :indented="i > 0"
          relative-time
          @open-images="openImages"
        />
      </ul>

      <ReplyComposer
        :target="target"
        @sent="onClose"
        @scheduled="onClose"
      />
    </nldd-container>

    <ImageLightbox
      v-if="lightboxOpen && currentImage"
      :src="currentImage.src"
      :alt="currentImage.alt"
      :position="lightboxPosition ?? undefined"
      :on-prev="lightboxPrev"
      :on-next="lightboxNext"
      :on-close="closeLightbox"
    />
  </Modal>
</template>

<style module>
/* MessageItem renders an <li>, so the thread needs a list of its own; the same
   reset the Postvak stream uses (UnreadMessageList .list). */
.thread {
  display: flex;
  flex-direction: column;
  gap: var(--primitives-space-4);
  margin: 0;
  padding: 0;
  list-style: none;
}
</style>
