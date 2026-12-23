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

  it('hands out its new groups on a change and again on a rollback, not on new props', async () => {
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
    const counts = () =>
      (wrapper.emitted('reactionsChange') ?? []).map(([groups]) =>
        (groups as { emoji: string; count: number; mine: boolean }[]).map((g) => [g.emoji, g.count, g.mine]),
      );
    expect(counts()).toEqual([]);

    await wrapper.find('[aria-label="thumbsup 2"]').trigger('click');
    expect(counts()).toEqual([[['thumbsup', 3, true]]]);
    await vi.waitFor(() => expect(counts()).toHaveLength(2));
    expect(counts()[1]).toEqual([['thumbsup', 2, false]]);

    await wrapper.setProps({ reactions: [{ emoji: 'tada', count: 1, mine: false }] });
    expect(counts()).toHaveLength(2);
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

  it('keeps that Escape from what is around it, and no other one', async () => {
    const wrapper = mountBar(withReactors);
    const around = vi.fn();
    document.body.addEventListener('keydown', around);
    const escape = () => {
      const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
      document.body.dispatchEvent(event);
      return event.defaultPrevented;
    };
    await wrapper.find('[aria-label="tada 2"]').trigger('mouseenter');
    await nextTick();
    expect(escape()).toBe(true);
    expect(around).not.toHaveBeenCalled();
    await nextTick();
    expect(escape()).toBe(false);
    expect(around).toHaveBeenCalledOnce();
    document.body.removeEventListener('keydown', around);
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
      const popover = wrapper.find('nldd-popover');
      expect(popover.attributes('role')).toBe('dialog');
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
      expect(wrapper.find('nldd-popover').exists()).toBe(true);
      wrapper.unmount();
    });

    it('keeps a short tap a toggle', async () => {
      const wrapper = mountBar(withReactors);
      const badge = wrapper.find('[aria-label="tada 2"]');
      await badge.trigger('pointerdown', touch);
      await vi.advanceTimersByTimeAsync(200);
      await badge.trigger('pointerup', touch);
      await vi.advanceTimersByTimeAsync(500);
      expect(wrapper.find('nldd-popover').exists()).toBe(false);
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
      expect(wrapper.find('nldd-popover').exists()).toBe(false);
      expect(badge.attributes('data-held')).toBeUndefined();
      wrapper.unmount();
    });

    it('lets a finger that moves away scroll instead', async () => {
      const wrapper = mountBar(withReactors);
      const badge = wrapper.find('[aria-label="tada 2"]');
      await badge.trigger('pointerdown', touch);
      await badge.trigger('pointermove', { ...touch, clientY: 40 });
      await vi.advanceTimersByTimeAsync(500);
      expect(wrapper.find('nldd-popover').exists()).toBe(false);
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

  describe('the sheet a long press opens', () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    const touch = { pointerType: 'touch', pointerId: 1, clientX: 10, clientY: 10 };
    const reactor = (id: string, name: string, mine = false) =>
      ({ user_id: id, display_name: name, username: id, avatar_version: 0, mine });
    const groups = [
      { emoji: 'thumbsup', count: 1, mine: false, reactors: [reactor('a', 'Sam Jansen')] },
      { emoji: 'tada', count: 2, mine: true, reactors: [reactor('b', 'Noor Visser'), reactor('me', 'Ik', true)] },
      { emoji: 'eyes', count: 1, mine: false, reactors: [reactor('c', 'Alex de Vries')] },
      // Nothing to list, so no tab.
      { emoji: 'rocket', count: 1, mine: false },
    ];
    const props = { ...withReactors, reactions: groups };

    async function longPress(wrapper: ReturnType<typeof mountBar>, label: string) {
      const badge = wrapper.find(`[aria-label="${label}"]`);
      await badge.trigger('pointerdown', touch);
      await vi.advanceTimersByTimeAsync(500);
      await badge.trigger('pointerup', touch);
      await vi.advanceTimersByTimeAsync(0);
      return badge;
    }
    const tabs = (wrapper: ReturnType<typeof mountBar>) =>
      wrapper.findAll('nldd-tab-bar-item').map((t) => `${t.attributes('text')}${t.attributes('current') ? ' *' : ''}`);
    const listed = (wrapper: ReturnType<typeof mountBar>) =>
      wrapper.findAll('nldd-popover li').map((li) => li.text().trim());
    async function choose(wrapper: ReturnType<typeof mountBar>, emoji: string) {
      const item = wrapper.find(`nldd-tab-bar-item[data-emoji="${emoji}"]`).element;
      wrapper.find('nldd-tab-bar').element.dispatchEvent(new CustomEvent('tab-change', { detail: { item } }));
      await nextTick();
    }

    it('is a dialog with a tab per reaction, the pressed one selected', async () => {
      const wrapper = mountBar(props);
      const badge = await longPress(wrapper, 'tada 2');
      const popover = wrapper.find('nldd-popover');
      expect(popover.attributes('role')).toBe('dialog');
      expect(popover.attributes('accessible-label')).toBe('Reacties');
      expect(tabs(wrapper)).toEqual(['👍 1', '🎉 2 *', '👀 1']);
      expect(listed(wrapper)).toEqual(['Jij', 'Noor Visser']);
      // A dialog is not a description of the badge.
      expect(badge.attributes('aria-describedby')).toBeUndefined();
      const panel = wrapper.find('[role="tabpanel"]');
      expect(panel.attributes('aria-labelledby')).toBe(
        wrapper.find('nldd-tab-bar-item[data-emoji="tada"]').attributes('id'),
      );
      wrapper.unmount();
    });

    it('lists the chosen tab and stays open', async () => {
      const wrapper = mountBar(props);
      await longPress(wrapper, 'tada 2');
      const popover = wrapper.find('nldd-popover').element;
      await choose(wrapper, 'eyes');
      expect(listed(wrapper)).toEqual(['Alex de Vries']);
      expect(tabs(wrapper)).toEqual(['👍 1', '🎉 2', '👀 1 *']);
      expect(wrapper.find('nldd-popover').element).toBe(popover);
      expect(wrapper.find('[role="tabpanel"]').attributes('aria-labelledby')).toContain('-tab-eyes');
      expect(fetch).not.toHaveBeenCalled();
      wrapper.unmount();
    });

    it('follows the reactions while open', async () => {
      const wrapper = mountBar(props);
      await longPress(wrapper, 'tada 2');
      await wrapper.setProps({
        reactions: [
          { ...groups[0], count: 2, reactors: [reactor('a', 'Sam Jansen'), reactor('d', 'Kim')] },
          groups[1],
          groups[2],
        ],
      });
      expect(tabs(wrapper)).toEqual(['👍 2', '🎉 2 *', '👀 1']);
      // The listed group goes: the one after it takes its place.
      await wrapper.setProps({ reactions: [groups[0], groups[2]] });
      expect(tabs(wrapper)).toEqual(['👍 1', '👀 1 *']);
      expect(listed(wrapper)).toEqual(['Alex de Vries']);
      // The last one goes: the one before it.
      await wrapper.setProps({ reactions: [groups[0]] });
      expect(tabs(wrapper)).toEqual(['👍 1 *']);
      await wrapper.setProps({ reactions: [] });
      expect(wrapper.find('nldd-popover').exists()).toBe(false);
      wrapper.unmount();
    });

    it('anchors to the listed badge when the pressed one goes', async () => {
      const wrapper = mount(ReactionBar, {
        props,
        attachTo: document.body,
        global: { plugins: [VueQueryPlugin] },
      });
      await longPress(wrapper, 'tada 2');
      const anchorOf = () =>
        (wrapper.find('nldd-popover').element as unknown as { anchorElement: Element }).anchorElement;
      expect(anchorOf()).toBe(wrapper.find('[aria-label="tada 2"]').element);
      await wrapper.setProps({ reactions: [groups[0], groups[2]] });
      await nextTick();
      expect(anchorOf()).toBe(wrapper.find('[aria-label="eyes 1"]').element);
      wrapper.unmount();
    });

    it('keeps the hover popover a tooltip for one emoji', async () => {
      const wrapper = mountBar(props);
      await wrapper.find('[aria-label="tada 2"]').trigger('mouseenter');
      await nextTick();
      const popover = wrapper.find('nldd-popover');
      expect(popover.attributes('role')).toBe('tooltip');
      expect(popover.attributes('accessible-label')).toBe('Reageerders');
      expect(wrapper.find('nldd-tab-bar').exists()).toBe(false);
      expect(wrapper.find('[role="tabpanel"]').exists()).toBe(false);
      expect(listed(wrapper)).toEqual(['Jij', 'Noor Visser']);
      expect(wrapper.find('[aria-label="tada 2"]').attributes('aria-describedby')).toBe(popover.attributes('id'));
      wrapper.unmount();
    });
  });

  describe('read only, as in an archived channel', () => {
    it('still shows who reacted, and takes no reaction', async () => {
      const wrapper = mountBar({ ...withReactors, readOnly: true });
      const badge = wrapper.find('[aria-label="tada 2"]');
      expect(badge.attributes('aria-disabled')).toBe('true');
      expect(badge.attributes('disabled')).toBeUndefined();

      await badge.trigger('click');
      expect(fetch).not.toHaveBeenCalled();
      expect(wrapper.find('[aria-label="tada 2"]').attributes('aria-pressed')).toBe('true');

      await badge.trigger('mouseenter');
      await nextTick();
      expect(wrapper.find('[role="tooltip"]').exists()).toBe(true);
      wrapper.unmount();
    });

    it('offers no control to add one, nor a way around it', async () => {
      const wrapper = mountBar({
        target: { kind: 'card', cardId: 'c-1' } as const,
        postId: 'p-1',
        reactions: [],
        readOnly: true,
      });
      expect(wrapper.find('[aria-label="Voeg reactie toe"]').exists()).toBe(false);

      (wrapper.vm as unknown as { toggle: (emoji: string) => void }).toggle('rocket');
      await nextTick();
      expect(fetch).not.toHaveBeenCalled();
      expect(wrapper.find('[data-emoji]').exists()).toBe(false);
    });

    it('is not how a reaction bar starts', () => {
      const wrapper = mountBar(withReactors);
      expect(wrapper.find('[aria-label="tada 2"]').attributes('aria-disabled')).toBeUndefined();
      expect(wrapper.find('[aria-label="Voeg reactie toe"]').exists()).toBe(true);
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

  describe('removing your reaction by keyboard', () => {
    const card = { kind: 'card', cardId: 'c-1' } as const;
    const thumbsup = { emoji: 'thumbsup', count: 1, mine: false };
    const tada = { emoji: 'tada', count: 1, mine: true };
    const eyes = { emoji: 'eyes', count: 1, mine: false };

    function mountAttached(props: object) {
      return mount(ReactionBar, {
        props: { target: card, postId: 'p-1', ...props },
        attachTo: document.body,
        global: { plugins: [VueQueryPlugin] },
      });
    }
    async function pressOn(wrapper: ReturnType<typeof mountAttached>, label: string) {
      const badge = wrapper.find(`[aria-label="${label}"]`);
      (badge.element as HTMLElement).focus();
      await badge.trigger('click');
      await nextTick();
      return badge;
    }

    beforeEach(() => {
      (fetch as ReturnType<typeof vi.fn>).mockResolvedValue({ ok: true, status: 204 });
    });

    it('moves focus to the next badge', async () => {
      const wrapper = mountAttached({ reactions: [thumbsup, tada, eyes] });
      await pressOn(wrapper, 'tada 1');
      expect(wrapper.find('[data-emoji="tada"]').exists()).toBe(false);
      expect(document.activeElement).toBe(wrapper.find('[aria-label="eyes 1"]').element);
      wrapper.unmount();
    });

    it('moves focus to the previous badge when it was the last one', async () => {
      const wrapper = mountAttached({ reactions: [thumbsup, tada] });
      await pressOn(wrapper, 'tada 1');
      expect(document.activeElement).toBe(wrapper.find('[aria-label="thumbsup 1"]').element);
      wrapper.unmount();
    });

    it('moves focus to the add button when no badge is left', async () => {
      const wrapper = mountAttached({ reactions: [tada] });
      await pressOn(wrapper, 'tada 1');
      expect(document.activeElement).toBe(wrapper.find('[aria-label="Voeg reactie toe"]').element);
      wrapper.unmount();
    });

    it('asks the caller to focus its own add control when the bar has none', async () => {
      const wrapper = mountAttached({ reactions: [tada], hideAdd: true });
      await pressOn(wrapper, 'tada 1');
      expect(wrapper.emitted('focusAdd')).toHaveLength(1);
      wrapper.unmount();
    });

    it('leaves focus on a badge that stays', async () => {
      const wrapper = mountAttached({ reactions: [{ ...tada, count: 2 }, eyes] });
      const badge = await pressOn(wrapper, 'tada 2');
      expect(document.activeElement).toBe(badge.element);
      expect(wrapper.emitted('focusAdd')).toBeUndefined();
      wrapper.unmount();
    });

    it('keeps the neighbour focused when a failed write brings the badge back', async () => {
      (fetch as ReturnType<typeof vi.fn>).mockResolvedValue({
        ok: false, status: 500, json: async () => ({ detail: 'boom' }),
      });
      const wrapper = mountAttached({ reactions: [tada, eyes] });
      await pressOn(wrapper, 'tada 1');
      const eyesBadge = wrapper.find('[aria-label="eyes 1"]').element;
      expect(document.activeElement).toBe(eyesBadge);
      await new Promise((r) => setTimeout(r, 50));
      expect(wrapper.find('[aria-label="tada 1"]').exists()).toBe(true);
      expect(document.activeElement).toBe(eyesBadge);
      wrapper.unmount();
    });

    it('does not move focus for a mouse click', async () => {
      const wrapper = mountAttached({ reactions: [thumbsup, tada, eyes] });
      const badge = wrapper.find('[aria-label="tada 1"]');
      // A mouse click focuses the button without :focus-visible; happy-dom
      // treats the two pseudo-classes as one.
      const matches = badge.element.matches.bind(badge.element);
      vi.spyOn(badge.element, 'matches').mockImplementation(
        (selector) => selector !== ':focus-visible' && matches(selector),
      );
      (badge.element as HTMLElement).focus();
      await badge.trigger('click');
      await nextTick();
      expect(wrapper.find('[data-emoji="tada"]').exists()).toBe(false);
      expect(wrapper.find('[data-emoji="eyes"]').element).not.toBe(document.activeElement);
      expect(wrapper.find('[data-emoji="thumbsup"]').element).not.toBe(document.activeElement);
      wrapper.unmount();
    });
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
