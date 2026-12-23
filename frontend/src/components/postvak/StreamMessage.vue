<!--
  One message of a Postvak row, context and unread alike: the message itself,
  its floating action bar and, while it is being answered, the composer under
  it. Whether it counts for the read cursor is the stream's call (`tracked`);
  the parent hands the element to seen-tracking.

  Reacting writes to Mattermost and nowhere else: the action bar picks the
  emoji and writes through MessageItem's own reaction bar, so both routes end
  up in one row. That makes the bar the add-reaction control, and MessageItem's
  own is hidden.
-->
<script setup lang="ts">
import { computed, ref, shallowRef } from 'vue';

import type { LightboxImage } from '../../composables/useImageLightbox';
import { isEditableTarget } from '../../lib/editableTarget';
import { shortcutFor } from '../../lib/shortcuts';
import type { MentionMap } from '../../lib/mentions';
import type { StreamItem } from '../../lib/unreadStream';
import type { Reactor } from '../../types/api';
import MessageItem from '../cards/MessageItem.vue';
import ReplyComposer from '../composer/ReplyComposer.vue';
import { postvakReactionTarget } from '../composer/reactionTarget';
import type { ReplyTarget } from '../composer/replyTarget';
import MessageActionBar from '../messages/MessageActionBar.vue';
import MessagePromoteMenu from './MessagePromoteMenu.vue';

const props = defineProps<{
  item: StreamItem;
  indented?: boolean;
  accountId: string;
  channelId: string;
  mentions: MentionMap;
  currentUser: Reactor | null;
  permalink: string | null;
  /** What the action bar names its buttons after. */
  subject: string;
  /** Set while this message is being answered: what the composer answers. */
  replyTarget: ReplyTarget | null;
  /** Leave "Antwoord" out, for a place where the reply would not show. */
  hideReply?: boolean;
  /** An archived channel: no reaction, and the caller hides "Antwoord". */
  readOnly?: boolean;
}>();

const emit = defineEmits<{
  reply: [];
  closeReply: [];
  openImages: [images: LightboxImage[], index: number];
}>();

const replying = computed(() => props.replyTarget !== null);
const target = computed(() => postvakReactionTarget(props.accountId, props.channelId));

// A function ref, not a string one: a string ref is only set after the render,
// and the parent's own ref callback asks for `element()` before that.
const message = shallowRef<InstanceType<typeof MessageItem> | null>(null);
const bar = shallowRef<InstanceType<typeof MessageActionBar> | null>(null);
const composer = shallowRef<{ focus: () => void; hasContent: () => boolean } | null>(null);

/** The action bar reveals on hover, and a menu whose trigger fades out from
 *  under the pointer is a trap. */
const menuOpen = ref(false);

function onMenuToggle(e: Event): void {
  menuOpen.value = (e as ToggleEvent).newState === 'open';
}

/**
 * The second Escape. The editor's own first one moves focus to its toolbar
 * rather than closing anything - it would be a keyboard trap otherwise, and a
 * dialog's Escape used to take it from there. A Postvak composer sits in the
 * page with no dialog behind it, so that second press had nowhere to land.
 */
function onComposerKeydown(e: KeyboardEvent): void {
  // The key is checked here rather than with Vue's `.escape` modifier: only
  // `.esc` is an alias in this version, and `.escape` silently matched nothing.
  if (e.key !== 'Escape') return;
  if (isEditableTarget(e)) return;
  e.stopPropagation();
  emit('closeReply');
}

defineExpose({
  element: (): Element | null => {
    const el = (message.value as { $el?: unknown } | null)?.$el;
    return el instanceof Element ? el : null;
  },
  focusReply: () => bar.value?.focusReply(),
  focusComposer: () => composer.value?.focus(),
  composerHasContent: () => composer.value?.hasContent() ?? false,
});
</script>

<template>
  <!-- The same component a card draws: attachments, reactions and the
       lightbox with it. -->
  <MessageItem
    :ref="(el) => (message = el as InstanceType<typeof MessageItem> | null)"
    :msg="item.msg"
    :target="target"
    :account-id="accountId"
    :mentions="mentions"
    :current-user="currentUser"
    :indented="indented"
    :unread="item.unread"
    :nav-id="item.tracked ? item.msg.post_id : undefined"
    relative-time
    hide-add-reaction
    :read-only="readOnly"
    @open-images="(images, index) => emit('openImages', images, index)"
    @focus-add-reaction="bar?.focusReact()"
  >
    <template #actions>
      <!-- Overlays the message's top-right corner, so revealing it moves
           nothing. -->
      <MessageActionBar
        ref="bar"
        :subject="subject"
        :active="replying || menuOpen"
        :reply-open="replying"
        :hide-reply="hideReply"
        :hide-react="readOnly"
        :reply-shortcut="item.tracked ? shortcutFor('item.reply') : ''"
        :account-id="accountId"
        @react="message?.toggleReaction($event)"
        @reply="emit('reply')"
      >
        <template #extra>
          <nldd-icon-button
            size="sm"
            appearance="neutral-transparent"
            icon="ellipsis"
            popup-type="menu"
            :class="$style.ellipsisMenu"
            :accessible-label="`Meer acties voor het bericht van ${subject}`"
            data-testid="message-action-more"
          >
            <MessagePromoteMenu
              slot="popup"
              :account-id="accountId"
              :channel-id="channelId"
              :post-id="item.msg.post_id"
              :permalink="permalink"
              @toggle="onMenuToggle"
            />
          </nldd-icon-button>
        </template>
      </MessageActionBar>
    </template>
  </MessageItem>
  <li
    v-if="replyTarget"
    data-composer-row
    @keydown="onComposerKeydown"
  >
    <ReplyComposer
      ref="composer"
      :target="replyTarget"
      @sent="emit('closeReply')"
      @scheduled="emit('closeReply')"
    />
  </li>
</template>

<style module>
/* NLDD has no vertical-dots icon; the button is icon-only and square, so
   rotating the whole host reads as a vertical stack without touching its
   shadow DOM. */
.ellipsisMenu {
  transform: rotate(90deg);
}
</style>
