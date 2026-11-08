import { VueQueryPlugin } from '@tanstack/vue-query';
import { mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h, nextTick } from 'vue';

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

vi.mock('@floating-ui/dom', () => ({
  computePosition: vi.fn().mockResolvedValue({
    x: 0, y: 0, placement: 'top', strategy: 'absolute', middlewareData: {},
  }),
  autoUpdate: vi.fn(() => () => {}),
  offset: vi.fn(() => ({})),
  flip: vi.fn(() => ({})),
  shift: vi.fn(() => ({})),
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
  afterEach(() => {
    vi.unstubAllGlobals();
    document.querySelectorAll('[role="tooltip"]').forEach((n) => n.remove());
  });

  it('renders existing reactions with counts', () => {
    const wrapper = mountBar({
      target: { kind: 'card', cardId: 'c-1' } as const,
      postId: 'p-1',
      reactions: [
        { emoji: 'thumbsup', count: 2, mine: false },
        { emoji: 'tada', count: 1, mine: true },
      ],
    });
    expect(wrapper.find('[aria-label="thumbsup 2"]').exists()).toBe(true);
    expect(wrapper.find('[aria-label="tada 1"]').exists()).toBe(true);
  });

  it('exposes whether the reaction is mine as aria-pressed', async () => {
    (fetch as ReturnType<typeof vi.fn>).mockResolvedValue({
      ok: true,
      status: 201,
      json: async () => ({ emoji: 'thumbsup', count: 3, mine: true }),
    });
    const wrapper = mountBar({
      target: { kind: 'card', cardId: 'c-1' } as const,
      postId: 'p-1',
      reactions: [
        { emoji: 'thumbsup', count: 2, mine: false },
        { emoji: 'tada', count: 1, mine: true },
      ],
    });
    expect(wrapper.find('[aria-label="thumbsup 2"]').attributes('aria-pressed')).toBe('false');
    expect(wrapper.find('[aria-label="tada 1"]').attributes('aria-pressed')).toBe('true');

    await wrapper.find('[aria-label="thumbsup 2"]').trigger('click');
    expect(wrapper.find('[aria-label="thumbsup 3"]').attributes('aria-pressed')).toBe('true');
  });

  it('click on non-mine badge increments count optimistically', async () => {
    (fetch as ReturnType<typeof vi.fn>).mockResolvedValue({
      ok: true,
      status: 201,
      json: async () => ({ emoji: 'thumbsup', count: 3, mine: true }),
    });
    const wrapper = mountBar({
      target: { kind: 'card', cardId: 'c-1' } as const,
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
      target: { kind: 'card', cardId: 'c-1' } as const,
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
      target: { kind: 'card', cardId: 'c-1' } as const,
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

  const withReactors = {
    target: { kind: 'card', cardId: 'c-1' } as const,
    postId: 'p-1',
    accountId: 'acc-1',
    reactions: [
      {
        emoji: 'tada',
        count: 2,
        mine: true,
        reactors: [
          { user_id: 'a', display_name: 'Sam Jansen', username: 'sam', avatar_version: 0, mine: false },
          { user_id: 'me', display_name: 'Ik Zelf', username: 'ik', avatar_version: 0, mine: true },
        ],
      },
    ],
  };

  // nldd-popover renders in-place (no Teleport), so query within the wrapper.
  it('opens a reactor popover on hover, "Jij" first', async () => {
    const wrapper = mountBar(withReactors);
    await wrapper.find('[aria-label="tada 2"]').trigger('mouseenter');
    await nextTick();
    expect(wrapper.find('[role="tooltip"]').exists()).toBe(true);
    const rows = wrapper.findAll('[role="tooltip"] li').map((li) => li.text().trim());
    expect(rows[0]).toContain('Jij');
    expect(rows[1]).toContain('Sam Jansen');
    wrapper.unmount();
  });

  it('opens the popover on keyboard focus too', async () => {
    const wrapper = mountBar(withReactors);
    await wrapper.find('[aria-label="tada 2"]').trigger('focus');
    await nextTick();
    expect(wrapper.find('[role="tooltip"]').exists()).toBe(true);
    wrapper.unmount();
  });

  it('closes the popover on Escape', async () => {
    const wrapper = mount(ReactionBar, {
      props: withReactors,
      attachTo: document.body,
      global: { plugins: [VueQueryPlugin] },
    });
    const badge = wrapper.find('[aria-label="tada 2"]');
    // .focus() moves DOM focus (sets document.activeElement) and fires the focus event.
    badge.element.focus();
    await nextTick();
    expect(wrapper.find('[role="tooltip"]').exists()).toBe(true);
    await badge.trigger('keydown', { key: 'Escape' });
    await nextTick();
    expect(wrapper.find('[role="tooltip"]').exists()).toBe(false);
    expect(document.activeElement).toBe(badge.element);
    wrapper.unmount();
  });

  it('closes a hover-opened popover on Escape via document', async () => {
    const wrapper = mountBar(withReactors);
    await wrapper.find('[aria-label="tada 2"]').trigger('mouseenter');
    await nextTick();
    expect(wrapper.find('[role="tooltip"]').exists()).toBe(true);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await nextTick();
    expect(wrapper.find('[role="tooltip"]').exists()).toBe(false);
    wrapper.unmount();
  });

  describe('long press on touch', () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    const touch = { pointerType: 'touch', pointerId: 1, clientX: 10, clientY: 10 };

    it('opens the reactor popover while held and keeps it on release, without toggling', async () => {
      const wrapper = mountBar(withReactors);
      const badge = wrapper.find('[aria-label="tada 2"]');
      await badge.trigger('pointerdown', touch);
      await vi.advanceTimersByTimeAsync(500);
      const popover = wrapper.find('[role="tooltip"]');
      expect(popover.exists()).toBe(true);
      expect(badge.attributes('data-held')).toBeDefined();
      // The release on the badge then counts as inside the popover.
      expect(badge.attributes('popovertarget')).toBe(popover.attributes('id'));

      await badge.trigger('pointerup', touch);
      await vi.advanceTimersByTimeAsync(0);
      expect(badge.attributes('popovertarget')).toBeUndefined();
      expect(badge.attributes('data-held')).toBeUndefined();
      const click = new MouseEvent('click', { bubbles: true, cancelable: true });
      badge.element.dispatchEvent(click);
      expect(click.defaultPrevented).toBe(true);
      expect(wrapper.find('[aria-label="tada 2"]').attributes('aria-pressed')).toBe('true');
      expect(fetch).not.toHaveBeenCalled();
      // The finger left the badge: no hover bridge to wait for.
      await badge.trigger('mouseleave');
      await vi.advanceTimersByTimeAsync(500);
      expect(wrapper.find('[role="tooltip"]').exists()).toBe(true);
      wrapper.unmount();
    });

    it('keeps a short tap a toggle', async () => {
      const wrapper = mountBar(withReactors);
      const badge = wrapper.find('[aria-label="tada 2"]');
      await badge.trigger('pointerdown', touch);
      await vi.advanceTimersByTimeAsync(200);
      await badge.trigger('pointerup', touch);
      await vi.advanceTimersByTimeAsync(500);
      expect(wrapper.find('[role="tooltip"]').exists()).toBe(false);
      await badge.trigger('click');
      expect(wrapper.find('[aria-label="tada 1"]').exists()).toBe(true);
      wrapper.unmount();
    });

    it('stops the mouse events and click a long press is followed by', async () => {
      const wrapper = mountBar(withReactors);
      const badge = wrapper.find('[aria-label="tada 2"]');
      await badge.trigger('pointerdown', touch);
      await vi.advanceTimersByTimeAsync(500);
      const end = new Event('touchend', { cancelable: true });
      badge.element.dispatchEvent(end);
      expect(end.defaultPrevented).toBe(true);
      wrapper.unmount();
    });

    it('leaves the touchend of a short tap alone', async () => {
      const wrapper = mountBar(withReactors);
      const badge = wrapper.find('[aria-label="tada 2"]');
      await badge.trigger('pointerdown', touch);
      const end = new Event('touchend', { cancelable: true });
      badge.element.dispatchEvent(end);
      expect(end.defaultPrevented).toBe(false);
      wrapper.unmount();
    });

    it('opens nothing when the finger turns into a scroll before the threshold', async () => {
      const wrapper = mountBar(withReactors);
      const badge = wrapper.find('[aria-label="tada 2"]');
      await badge.trigger('pointerdown', touch);
      await vi.advanceTimersByTimeAsync(300);
      await badge.trigger('pointercancel', touch);
      await vi.advanceTimersByTimeAsync(500);
      expect(wrapper.find('[role="tooltip"]').exists()).toBe(false);
      expect(badge.attributes('data-held')).toBeUndefined();
      wrapper.unmount();
    });

    it('lets a finger that moves away scroll instead', async () => {
      const wrapper = mountBar(withReactors);
      const badge = wrapper.find('[aria-label="tada 2"]');
      await badge.trigger('pointerdown', touch);
      await badge.trigger('pointermove', { ...touch, clientY: 40 });
      await vi.advanceTimersByTimeAsync(500);
      expect(wrapper.find('[role="tooltip"]').exists()).toBe(false);
      wrapper.unmount();
    });

    it('does not swallow the next tap when the long press produced no click', async () => {
      const wrapper = mountBar(withReactors);
      const badge = wrapper.find('[aria-label="tada 2"]');
      await badge.trigger('pointerdown', touch);
      await vi.advanceTimersByTimeAsync(500);
      await badge.trigger('pointerup', touch);

      await badge.trigger('pointerdown', touch);
      await badge.trigger('pointerup', touch);
      await badge.trigger('click');
      expect(wrapper.find('[aria-label="tada 1"]').exists()).toBe(true);
      wrapper.unmount();
    });

    it('suppresses the context menu a long press raises', async () => {
      const wrapper = mountBar(withReactors);
      const badge = wrapper.find('[aria-label="tada 2"]');
      await badge.trigger('pointerdown', touch);
      const menu = new MouseEvent('contextmenu', { cancelable: true });
      badge.element.dispatchEvent(menu);
      expect(menu.defaultPrevented).toBe(true);
      wrapper.unmount();
    });

    it('leaves a mouse alone: holding the button is still a click', async () => {
      const wrapper = mountBar(withReactors);
      const badge = wrapper.find('[aria-label="tada 2"]');
      await badge.trigger('pointerdown', { ...touch, pointerType: 'mouse' });
      await vi.advanceTimersByTimeAsync(800);
      const menu = new MouseEvent('contextmenu', { cancelable: true });
      badge.element.dispatchEvent(menu);
      expect(menu.defaultPrevented).toBe(false);
      await badge.trigger('click');
      expect(wrapper.find('[aria-label="tada 1"]').exists()).toBe(true);
      wrapper.unmount();
    });
  });

  it('does not open a popover when the group has no reactors', async () => {
    const wrapper = mountBar({
      target: { kind: 'card', cardId: 'c-1' } as const,
      postId: 'p-1',
      reactions: [{ emoji: 'tada', count: 1, mine: false }],
    });
    await wrapper.find('[aria-label="tada 1"]').trigger('mouseenter');
    await nextTick();
    expect(wrapper.find('[role="tooltip"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it('renders a custom emoji reaction as an <img> to the proxy', () => {
    const wrapper = mountBar({
      target: { kind: 'card', cardId: 'c-1' } as const, postId: 'p-1', accountId: 'acc-1',
      reactions: [{ emoji: 'partyparrot', count: 2, mine: false, reactors: [] }],
    });
    const img = wrapper.find('img');
    expect(img.exists()).toBe(true);
    expect(img.attributes('src')).toBe('/api/mm/emoji/name/partyparrot?account_id=acc-1');
    expect(img.attributes('alt')).toBe(':partyparrot:');
  });

  it('falls back to :name: text when the custom emoji image errors', async () => {
    const wrapper = mountBar({
      target: { kind: 'card', cardId: 'c-1' } as const, postId: 'p-1', accountId: 'acc-1',
      reactions: [{ emoji: 'partyparrot', count: 1, mine: false, reactors: [] }],
    });
    await wrapper.find('img').trigger('error');
    expect(wrapper.find('img').exists()).toBe(false);
    expect(wrapper.text()).toContain(':partyparrot:');
  });

  it('still renders a standard emoji as a glyph (no img)', () => {
    const wrapper = mountBar({
      target: { kind: 'card', cardId: 'c-1' } as const, postId: 'p-1', accountId: 'acc-1',
      reactions: [{ emoji: 'thumbsup', count: 1, mine: false, reactors: [] }],
    });
    expect(wrapper.find('img').exists()).toBe(false);
  });
});
