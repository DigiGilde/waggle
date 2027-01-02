/**
 * What every drawn message of one channel needs, wherever it is drawn: a
 * composer under the message being answered, its Mattermost link, resolved
 * @-mentions and the lightbox. The Postvak row and the channel page differ in
 * which messages they draw, not in what can be done with one.
 */
import { computed, nextTick, ref } from 'vue';

import { useAccounts, useSettings } from '../api/hooks';
import { postReplyTarget } from '../components/composer/replyTarget';
import { channelTargetFromPost } from '../lib/channelLabel';
import { authorName } from '../lib/messageAuthor';
import { mmSchemeFor, postPermalink } from '../lib/mmLinks';
import { blockItems, type Entry, type ThreadBlock } from '../lib/threadBlocks';
import type { StreamItem } from '../lib/unreadStream';
import type { ChannelType, Reactor, ThreadMessage } from '../types/api';
import { useImageLightbox } from './useImageLightbox';
import { useMessageMentions } from './useMessageMentions';

/** What StreamMessage exposes. */
interface StreamMessageHandle {
  element: () => Element | null;
  focusReply: () => void;
  focusComposer: () => void;
  composerHasContent: () => boolean;
}

interface StreamChannel {
  channel_id: string;
  /** The unread listing types this as a plain string. The values are the same
   *  four Mattermost channel types. */
  channel_type: string;
  display_name: string;
  team_name?: string | null;
  team_display_name?: string | null;
}

interface StreamMessagesOptions {
  accountId: () => string;
  channel: () => StreamChannel;
  currentUser: () => Reactor | null;
  entries: () => Entry[];
  /** Whether a block draws all its earlier replies or only the last few. */
  isRevealed: (block: ThreadBlock) => boolean;
  /** Tells two messages from one person apart in the names of their actions. */
  formatTime: (iso: string) => string;
  /** Before a composer opens in this thread. */
  onAnswer?: (rootId: string) => void;
  /** Keep a reply out of the channel, where it would not show. */
  threadOnly?: () => boolean;
  /** Seen-tracking. Only ever handed a tracked item: context moves no cursor. */
  observe?: (el: Element | null, postId: string) => void;
}

export function useStreamMessages(opts: StreamMessagesOptions) {
  /** Which thread a drawn message belongs to. The block's own message and its
   *  earlier replies count too: answering those is answering the thread. */
  const threadOf = computed(() => {
    const map = new Map<string, string>();
    for (const entry of opts.entries()) {
      if (entry.kind !== 'thread') continue;
      for (const item of blockItems(entry.block, opts.isRevealed(entry.block))) {
        map.set(item.msg.post_id, entry.block.rootId);
      }
    }
    return map;
  });

  const drawn = computed<ThreadMessage[]>(() =>
    opts.entries().flatMap((e) =>
      e.kind === 'message'
        ? [e.item.msg]
        : blockItems(e.block, opts.isRevealed(e.block)).map((i) => i.msg),
    ),
  );

  /** The block a message is drawn in, else the thread Mattermost says it
   *  replies in, else its own. */
  function threadOfMessage(m: ThreadMessage): string {
    return threadOf.value.get(m.post_id) ?? (m.root_id || m.post_id);
  }

  function threadOfPost(postId: string): string {
    const m = drawn.value.find((x) => x.post_id === postId);
    return m ? threadOfMessage(m) : postId;
  }

  /** The message being answered, if any. One composer at a time: a second one
   *  further down reads as a second draft. */
  const replyingTo = ref<string | null>(null);

  /** Every drawn message by post id: the composer hands focus back to the
   *  button that opened it instead of dropping the user on <body>. */
  const handles = new Map<string, StreamMessageHandle>();

  function registerMessage(item: StreamItem, instance: unknown): void {
    const postId = item.msg.post_id;
    const handle = instance as StreamMessageHandle | null;
    if (handle) handles.set(postId, handle);
    else handles.delete(postId);
    if (item.tracked) opts.observe?.(handle?.element() ?? null, postId);
  }

  async function toggleReply(postId: string): Promise<void> {
    const current = replyingTo.value;
    // A thread has one reply in progress: "Antwoord" anywhere in it goes back
    // to that reply instead of starting another under this message.
    if (current && current !== postId && threadOfPost(current) === threadOfPost(postId)) {
      handles.get(current)?.focusComposer();
      return;
    }
    if (current === postId) {
      closeReply(postId);
      return;
    }
    replyingTo.value = postId;
    opts.onAnswer?.(threadOfPost(postId));
    await nextTick();
    handles.get(postId)?.focusComposer();
  }

  function closeReply(postId: string): void {
    replyingTo.value = null;
    handles.get(postId)?.focusReply();
  }

  const replyTarget = computed(() => {
    const m = drawn.value.find((x) => x.post_id === replyingTo.value);
    if (!m) return null;
    const channel = opts.channel();
    const channelType = channel.channel_type as ChannelType;
    const rootId = threadOfMessage(m);
    return postReplyTarget({
      accountId: opts.accountId(),
      channelId: channel.channel_id,
      postId: m.post_id,
      authorName: authorName(m),
      channelTarget: channelTargetFromPost({
        channel_type: channelType,
        channel_display_name: channel.display_name,
      }),
      threadId: rootId,
      threadOnly: opts.threadOnly?.(),
      draft: {
        rootId,
        channelType,
        channelDisplayName: channel.display_name,
        teamDisplayName: channel.team_display_name ?? null,
      },
    });
  });

  const accounts = useAccounts();

  /** The Mattermost link for one message. Null while the account list loads. */
  function permalinkFor(postId: string): string | null {
    const account = accounts.data.value?.accounts.find((a) => a.id === opts.accountId());
    return postPermalink(account?.base_url, opts.channel().team_name, postId);
  }

  const lightbox = useImageLightbox();

  const settings = useSettings();
  const {
    mentions,
    popover: mentionPopover,
    bind: bindMentions,
    close: closeMentionPopover,
  } = useMessageMentions({
    accountId: opts.accountId,
    channelId: () => opts.channel().channel_id,
    // Folded replies too: they are there at once when the thread opens.
    texts: () =>
      opts.entries().flatMap((e) =>
        e.kind === 'message'
          ? [e.item.msg.message]
          : [e.block.root, ...e.block.earlier, ...e.block.fresh].map((i) => i?.msg.message),
      ),
    // Any message will do: a profile link needs only server and team.
    permalink: () => (drawn.value[0] ? permalinkFor(drawn.value[0].post_id) : null),
    scheme: () => mmSchemeFor(settings.data.value?.open_links_in_desktop_app ?? false),
  });

  function messageBindings(item: StreamItem) {
    const { msg } = item;
    const postId = msg.post_id;
    return {
      item,
      accountId: opts.accountId(),
      channelId: opts.channel().channel_id,
      mentions: mentions.value,
      currentUser: opts.currentUser(),
      permalink: permalinkFor(postId),
      subject: `${authorName(msg)}, ${opts.formatTime(msg.posted_at)}`,
      replyTarget: replyingTo.value === postId ? replyTarget.value : null,
      onReply: () => toggleReply(postId),
      onCloseReply: () => closeReply(postId),
      onOpenImages: lightbox.openImages,
    };
  }

  return {
    drawn,
    replyingTo,
    messageBindings,
    registerMessage,
    toggleReply,
    elementOf: (postId: string): Element | null => handles.get(postId)?.element() ?? null,
    hasOpenReply: (): boolean =>
      !!replyingTo.value && (handles.get(replyingTo.value)?.composerHasContent() ?? false),
    bindMentions,
    mentionPopover,
    closeMentionPopover,
    lightbox,
  };
}
