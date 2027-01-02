import { VueQueryPlugin } from '@tanstack/vue-query';
import { mount } from '@vue/test-utils';
import { afterEach, expect, it, vi } from 'vitest';

import type { ThreadMessage } from '../../types/api';
import { postvakReactionTarget } from '../composer/reactionTarget';
import MessageItem from './MessageItem.vue';

const msg: ThreadMessage = {
  post_id: 'p1',
  root_id: '',
  is_root: true,
  reply_count: 0,
  author_id: 'u-noor',
  author_username: 'noor',
  author_display_name: 'Noor Bakker',
  author_avatar_version: 0,
  message: 'hallo',
  posted_at: '2026-03-04T09:15:00Z',
  is_saved: false,
  attachments: [],
  reactions: [],
};

afterEach(() => vi.unstubAllGlobals());

it('passes the new reaction groups of its bar on', async () => {
  vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
  const wrapper = mount(MessageItem, {
    props: {
      msg,
      target: postvakReactionTarget('a1', 'c1'),
      accountId: 'a1',
      mentions: {},
      currentUser: null,
      hideAddReaction: true,
    },
    global: { plugins: [VueQueryPlugin] },
  });

  wrapper.vm.toggleReaction('+1');
  expect(wrapper.emitted('reactionsChange')).toEqual([
    [[expect.objectContaining({ emoji: '+1', count: 1, mine: true })]],
  ]);
  wrapper.unmount();
});
