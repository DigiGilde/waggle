import { flushPromises, mount } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ref } from 'vue';

import type { ScheduledPost } from '../../types/api';

const { cancelMutate, items } = vi.hoisted(() => ({
  cancelMutate: vi.fn(),
  items: { value: [] as unknown[] },
}));

vi.mock('../../api/outgoingPosts', () => ({
  useScheduledPostsForCard: () => ({ data: ref({ items: items.value }) }),
  useCancelScheduled: () => ({ mutate: cancelMutate }),
  useSendNow: () => ({ mutate: vi.fn() }),
}));
vi.mock('../../api/mentions', () => ({
  useResolvedMentions: () => ({ data: { value: {} } }),
}));
vi.mock('./ScheduledPostEditDialog.vue', () => ({
  default: { name: 'ScheduledPostEditDialog', props: ['post', 'onClose'], template: '<div />' },
}));

import ScheduledStrip from './ScheduledStrip.vue';

function makePost(overrides: Partial<ScheduledPost> = {}): ScheduledPost {
  return {
    id: 'post-1',
    card_id: 'card-1',
    account_id: 'acc-1',
    channel_id: null,
    channel_type: null,
    channel_display_name: null,
    team_display_name: null,
    state: 'scheduled',
    content: 'Hallo daar',
    scheduled_at: '2026-05-01T09:00:00.000Z',
    sequence: 0,
    abort_on_thread_change: false,
    mark_card_done_on_send: false,
    cancellation_reason: null,
    cancellation_detail: null,
    files: [],
    sent_post_id: null,
    sending_attempts: 0,
    last_error: null,
    last_attempt_at: null,
    created_at: '2026-04-27T00:00:00Z',
    updated_at: '2026-04-27T00:00:00Z',
    ...overrides,
  };
}

describe('ScheduledStrip edit', () => {
  beforeEach(() => {
    cancelMutate.mockReset();
  });

  it('opens the edit dialog on the post and leaves its schedule alone', async () => {
    const post = makePost();
    items.value = [post];
    const wrapper = mount(ScheduledStrip, { props: { cardId: 'card-1' } });

    await wrapper.find('nldd-icon-button[accessible-label="Bewerken"]').trigger('click');

    const dialog = wrapper.findComponent({ name: 'ScheduledPostEditDialog' });
    expect(dialog.props('post')).toEqual(post);
    expect(cancelMutate).not.toHaveBeenCalled();

    (dialog.props('onClose') as () => void)();
    await flushPromises();
    expect(wrapper.findComponent({ name: 'ScheduledPostEditDialog' }).exists()).toBe(false);
  });
});

describe('ScheduledStrip preview length', () => {
  it('a long message opens to its full text', async () => {
    items.value = [makePost({ content: `${'woord '.repeat(100)}SLOT` })];
    const wrapper = mount(ScheduledStrip, { props: { cardId: 'card-1' } });
    expect(wrapper.text()).not.toContain('SLOT');

    await wrapper.find('nldd-button[text="Meer lezen"]').trigger('click');
    expect(wrapper.text()).toContain('SLOT');
  });

  it('a short message needs no toggle', () => {
    items.value = [makePost()];
    const wrapper = mount(ScheduledStrip, { props: { cardId: 'card-1' } });
    expect(wrapper.text()).toContain('Hallo daar');
    expect(wrapper.find('nldd-button[text="Meer lezen"]').exists()).toBe(false);
  });
});

describe('ScheduledStrip send progress', () => {
  it.each([
    [90_000, true],
    [5_000, false],
  ])('after %i ms of sending, says it is checking: %s', (ago, checking) => {
    const post = makePost({
      state: 'sending',
      last_attempt_at: new Date(Date.now() - ago).toISOString(),
    });
    items.value = [post];
    const wrapper = mount(ScheduledStrip, { props: { cardId: 'card-1' } });
    expect(wrapper.find('[data-test="send-progress"]').exists()).toBe(checking);
    expect(wrapper.text().includes('Wordt nu verzonden...')).toBe(!checking);
  });
});
