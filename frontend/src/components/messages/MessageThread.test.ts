import { mount } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../postvak/StreamMessage.vue', () => ({ default: { template: '<li />' } }));

import type { StreamItem } from '../../lib/unreadStream';
import type { ThreadMessage } from '../../types/api';
import MessageThread from './MessageThread.vue';

describe('MessageThread', () => {
  it('lets go of its own message when Mattermost no longer has that', async () => {
    const root: StreamItem = {
      msg: { post_id: 'p1', author_username: 'noor' } as ThreadMessage,
      unread: false,
      tracked: true,
    };
    const registerMessage = vi.fn();
    const wrapper = mount(MessageThread, {
      props: {
        root,
        block: null,
        replies: [],
        followBusy: false,
        messageBindings: () => ({}) as never,
        registerMessage,
      },
    });
    expect(registerMessage).toHaveBeenLastCalledWith(root, expect.anything());

    await wrapper.setProps({ root: null });

    expect(registerMessage).toHaveBeenLastCalledWith(root, null);
  });
});
