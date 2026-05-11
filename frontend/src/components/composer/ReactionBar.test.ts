import { VueQueryPlugin } from '@tanstack/vue-query';
import { mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h } from 'vue';

// Avoid loading the full EmojiPicker in unit tests - mock it.
vi.mock('./EmojiPicker.vue', () => ({
  default: defineComponent({
    name: 'EmojiPickerMock',
    emits: ['select', 'close'],
    setup(_props, { emit }) {
      return () =>
        h('div', { 'data-testid': 'mock-picker' }, [
          h(
            'button',
            { onClick: () => emit('select', { name: 'rocket', unicode: '🚀' }) },
            'pick-rocket',
          ),
          h('button', { onClick: () => emit('close') }, 'close'),
        ]);
    },
  }),
}));

import ReactionBar from './ReactionBar.vue';

function mountBar(props: object) {
  return mount(ReactionBar, {
    props,
    global: {
      plugins: [VueQueryPlugin],
    },
  });
}

describe('ReactionBar', () => {
  beforeEach(() => vi.stubGlobal('fetch', vi.fn()));
  afterEach(() => vi.unstubAllGlobals());

  it('renders existing reactions with counts', () => {
    const wrapper = mountBar({
      cardId: 'c-1',
      postId: 'p-1',
      reactions: [
        { emoji: 'thumbsup', count: 2, mine: false },
        { emoji: 'tada', count: 1, mine: true },
      ],
    });
    expect(wrapper.find('[aria-label="thumbsup 2"]').exists()).toBe(true);
    expect(wrapper.find('[aria-label="tada 1"]').exists()).toBe(true);
  });

  it('click on non-mine badge increments count optimistically', async () => {
    (fetch as ReturnType<typeof vi.fn>).mockResolvedValue({
      ok: true,
      status: 201,
      json: async () => ({ emoji: 'thumbsup', count: 3, mine: true }),
    });
    const wrapper = mountBar({
      cardId: 'c-1',
      postId: 'p-1',
      reactions: [{ emoji: 'thumbsup', count: 2, mine: false }],
    });
    await wrapper.find('[aria-label="thumbsup 2"]').trigger('click');
    // Optimistic update: count should now be 3
    expect(wrapper.find('[aria-label="thumbsup 3"]').exists()).toBe(true);
  });

  it('click on mine badge decrements + calls DELETE', async () => {
    (fetch as ReturnType<typeof vi.fn>).mockResolvedValue({ ok: true, status: 204 });
    const wrapper = mountBar({
      cardId: 'c-1',
      postId: 'p-1',
      reactions: [{ emoji: 'thumbsup', count: 1, mine: true }],
    });
    await wrapper.find('[aria-label="thumbsup 1"]').trigger('click');
    // Optimistic: count 1 - 1 = 0, badge removed
    expect(wrapper.find('[aria-label^="thumbsup"]').exists()).toBe(false);
    // Wait a tick for mutation to fire
    await new Promise((r) => setTimeout(r, 0));
    const calls = (fetch as ReturnType<typeof vi.fn>).mock.calls;
    const deleteCall = calls.find((c: unknown[]) => String(c[0]).includes('/reactions/'));
    expect(deleteCall).toBeDefined();
    expect((deleteCall as unknown[])[1]).toMatchObject({ method: 'DELETE' });
  });

  it('rolls back on server error', async () => {
    (fetch as ReturnType<typeof vi.fn>).mockResolvedValue({
      ok: false,
      status: 500,
      json: async () => ({ detail: 'boom' }),
    });
    const wrapper = mountBar({
      cardId: 'c-1',
      postId: 'p-1',
      reactions: [{ emoji: 'thumbsup', count: 2, mine: false }],
    });
    await wrapper.find('[aria-label="thumbsup 2"]').trigger('click');
    // Optimistic: count 3
    expect(wrapper.find('[aria-label="thumbsup 3"]').exists()).toBe(true);
    // Wait for server error + rollback
    await new Promise((r) => setTimeout(r, 50));
    expect(wrapper.find('[aria-label="thumbsup 2"]').exists()).toBe(true);
  });
});
