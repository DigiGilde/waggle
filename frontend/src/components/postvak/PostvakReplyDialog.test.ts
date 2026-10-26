import { mount } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';
import { computed } from 'vue';

import type { Draft, ThreadMessage } from '../../types/api';

const { threadState, refetch } = vi.hoisted(() => ({
  threadState: { isLoading: false, failedCount: 0, messages: [] as ThreadMessage[] },
  refetch: vi.fn(),
}));

vi.mock('../../api/unread', () => ({
  useUnreadThreadPosts: vi.fn(() =>
    computed(() => ({
      isLoading: threadState.isLoading,
      failedCount: threadState.failedCount,
      threads: threadState.isLoading
        ? []
        : [{ messages: threadState.messages, current_user: null }],
      refetch,
    })),
  ),
}));
vi.mock('../Modal.vue', () => ({
  default: { name: 'Modal', props: ['title', 'size'], template: '<div><slot /></div>' },
}));
vi.mock('../cards/MessageItem.vue', () => ({
  default: { name: 'MessageItem', props: ['msg', 'indented'], template: '<li>{{ msg.message }}</li>' },
}));
vi.mock('../composer/ReplyComposer.vue', () => ({
  default: { name: 'ReplyComposer', props: ['target'], template: '<div />' },
}));
vi.mock('../composer/replyTarget', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../composer/replyTarget')>();
  return { ...actual, postReplyTarget: vi.fn(actual.postReplyTarget) };
});

import { postReplyTarget } from '../composer/replyTarget';
import PostvakReplyDialog from './PostvakReplyDialog.vue';

const draft = {
  id: 'd-1',
  card_id: null,
  content: 'half af',
  files: [],
  updated_at: '2026-09-28T10:00:00Z',
  account_id: 'acc-1',
  channel_id: 'chan-1',
  root_id: 'root-1',
  channel_type: 'O',
  channel_display_name: 'Ontwikkeling',
  team_display_name: 'Dev',
} satisfies Draft;

function message(id: string, text: string): ThreadMessage {
  return {
    post_id: id,
    author_id: 'u',
    author_username: 'noor',
    author_display_name: 'Noor',
    message: text,
    posted_at: '2026-09-28T09:00:00Z',
    is_root: id === 'root-1',
    is_saved: false,
    attachments: [],
    reactions: [],
  };
}

function mountDialog(onClose = vi.fn()) {
  return mount(PostvakReplyDialog, { props: { draft, onClose } });
}

describe('PostvakReplyDialog', () => {
  it('shows the thread the concept answers, its replies indented', () => {
    threadState.isLoading = false;
    threadState.failedCount = 0;
    threadState.messages = [message('root-1', 'Wie pakt dit op?'), message('r-1', 'Ik kijk even')];
    const wrapper = mountDialog();

    expect(wrapper.findComponent({ name: 'Modal' }).props('title')).toBe(
      'Antwoord in Ontwikkeling · Dev',
    );
    const items = wrapper.findAllComponents({ name: 'MessageItem' });
    expect(items.map((i) => i.props('indented'))).toEqual([false, true]);
    expect(wrapper.text()).toContain('Wie pakt dit op?');
  });

  it('opens the composer on the same concept the Postvak kept', () => {
    mountDialog();

    expect(vi.mocked(postReplyTarget).mock.calls.at(-1)?.[0]).toMatchObject({
      accountId: 'acc-1',
      channelId: 'chan-1',
      postId: 'root-1',
      draftId: 'd-1',
      draft: { rootId: 'root-1', channelDisplayName: 'Ontwikkeling' },
    });
  });

  // The message may be gone or the channel left; the text is still the user's.
  it('keeps the composer when the thread will not load, and offers a retry', async () => {
    threadState.failedCount = 1;
    const wrapper = mountDialog();

    expect(wrapper.find('nldd-banner').attributes('text')).toBe('De draad laden is mislukt.');
    expect(wrapper.findComponent({ name: 'ReplyComposer' }).exists()).toBe(true);
    await wrapper.find('nldd-banner nldd-button').trigger('click');
    expect(refetch).toHaveBeenCalled();
    threadState.failedCount = 0;
  });

  it('closes once the reply is sent or scheduled', async () => {
    const onClose = vi.fn();
    const wrapper = mountDialog(onClose);
    const composer = wrapper.findComponent({ name: 'ReplyComposer' });

    composer.vm.$emit('sent');
    composer.vm.$emit('scheduled');

    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
