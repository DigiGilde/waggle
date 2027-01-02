import { defineComponent, h } from 'vue';
import { mount } from '@vue/test-utils';
import { describe, it, expect, vi } from 'vitest';

vi.mock('../composer/EmojiPicker.vue', () => ({
  default: defineComponent({
    name: 'EmojiPicker',
    emits: ['select', 'close'],
    setup: (_p, { emit }) => () =>
      h(
        'button',
        { 'data-testid': 'pick-plus-one', onClick: () => emit('select', { name: '+1' }) },
        '+1',
      ),
  }),
}));

import MessageActionBar from './MessageActionBar.vue';

function mountBar() {
  return mount(MessageActionBar, {
    props: { subject: 'Noor Bakker' },
    slots: { extra: '<button data-testid="extra-control">Meer</button>' },
  });
}

describe('MessageActionBar', () => {
  it('names every action after the message it acts on', () => {
    const wrapper = mountBar();

    expect(
      wrapper.find('[data-testid="message-action-reply"]').attributes('accessible-label'),
    ).toBe('Antwoord op het bericht van Noor Bakker');
    expect(
      wrapper.find('[data-testid="message-action-react"]').attributes('accessible-label'),
    ).toBe('Reageer met een emoji op het bericht van Noor Bakker');
  });

  it('names the reply key in the accessible name, and only when there is one', () => {
    const withKey = mount(MessageActionBar, {
      props: { subject: 'Noor Bakker', replyShortcut: 'R' },
    });
    expect(
      withKey.find('[data-testid="message-action-reply"]').attributes('accessible-label'),
    ).toBe('Antwoord op het bericht van Noor Bakker R');

    const withoutKey = mount(MessageActionBar, {
      props: { subject: 'Noor Bakker', replyShortcut: '' },
    });
    expect(
      withoutKey.find('[data-testid="message-action-reply"]').attributes('accessible-label'),
    ).toBe('Antwoord op het bericht van Noor Bakker');
  });

  // It toggles the composer, so it says whether that is open - to the eye and
  // to a screen reader. `undefined` when closed: NLDD reads the attribute with
  // hasAttribute(), so a written "false" would count as open.
  it('marks the reply action expanded while its composer is open', () => {
    const closed = mountBar();
    expect(closed.find('[data-testid="message-action-reply"]').attributes('expanded')).toBeUndefined();

    const open = mount(MessageActionBar, {
      props: { subject: 'Noor Bakker', replyOpen: true },
    });
    expect(open.find('[data-testid="message-action-reply"]').attributes('expanded')).toBe('true');
  });

  // Icon-only left the reply action to be guessed from an arrow.
  it('labels the reply action in words, not only for a screen reader', () => {
    expect(mountBar().find('[data-testid="message-action-reply"]').attributes('text')).toBe(
      'Antwoord',
    );
  });

  it('offers reacting and replying', () => {
    const wrapper = mountBar();

    expect(wrapper.find('[data-testid="message-action-react"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="message-action-reply"]').exists()).toBe(true);
  });

  // Search results have no composer to open: the hit leads to the channel instead.
  it('leaves the reply action out when asked, and keeps the rest', () => {
    const wrapper = mount(MessageActionBar, {
      props: { subject: 'Noor Bakker', hideReply: true },
      slots: { extra: '<button data-testid="extra-control">Meer</button>' },
    });

    expect(wrapper.find('[data-testid="message-action-reply"]').exists()).toBe(false);
    expect(wrapper.find('nldd-tooltip').exists()).toBe(false);
    expect(wrapper.find('[data-testid="message-action-react"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="extra-control"]').exists()).toBe(true);
    // Nothing to focus, and no throw for a caller that still asks.
    expect(() => (wrapper.vm as unknown as { focusReply: () => void }).focusReply()).not.toThrow();
  });

  // An archived channel takes no reaction.
  it('leaves the emoji button out when asked, and keeps the rest', () => {
    const wrapper = mount(MessageActionBar, {
      props: { subject: 'Noor Bakker', hideReact: true },
      slots: { extra: '<button data-testid="extra-control">Meer</button>' },
    });

    expect(wrapper.find('[data-testid="message-action-react"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="message-action-reply"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="extra-control"]').exists()).toBe(true);
    // Nothing to focus, and no throw for a caller that still asks.
    expect(() => (wrapper.vm as unknown as { focusReact: () => void }).focusReact()).not.toThrow();
  });

  it('closes an open picker when reacting is no longer possible, and keeps it closed', async () => {
    const wrapper = mountBar();
    await wrapper.find('[data-testid="message-action-react"]').trigger('click');
    expect(wrapper.find('[data-testid="pick-plus-one"]').exists()).toBe(true);

    await wrapper.setProps({ hideReact: true });
    expect(wrapper.find('[data-testid="pick-plus-one"]').exists()).toBe(false);
    expect(wrapper.find('.wg-message-actions').attributes('data-open')).toBeUndefined();

    await wrapper.setProps({ hideReact: false });
    expect(wrapper.find('[data-testid="message-action-react"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="pick-plus-one"]').exists()).toBe(false);
  });

  // A control the caller brings whole, so the bar stays free of what it means.
  it('puts a caller-supplied control in the bar itself', () => {
    const wrapper = mountBar();
    const extra = wrapper.find('[data-testid="extra-control"]');

    expect(extra.exists()).toBe(true);
    expect(wrapper.find('.wg-message-actions').element.contains(extra.element)).toBe(true);
  });

  it('marks the react action expanded while its picker is open', async () => {
    const wrapper = mountBar();
    const react = () => wrapper.find('[data-testid="message-action-react"]');
    // `expanded`, not `aria-expanded`: only the property reaches the button in
    // the shadow root.
    expect(react().attributes('expanded')).toBeUndefined();
    expect(react().attributes('aria-expanded')).toBeUndefined();
    expect(react().attributes('popup-type')).toBe('dialog');

    await react().trigger('click');
    expect(react().attributes('expanded')).toBe('true');

    await react().trigger('click');
    expect(react().attributes('expanded')).toBeUndefined();
  });

  it('emits the Mattermost emoji name, not the character', async () => {
    const wrapper = mountBar();
    await wrapper.find('[data-testid="message-action-react"]').trigger('click');
    await wrapper.find('[data-testid="pick-plus-one"]').trigger('click');

    expect(wrapper.emitted('react')).toEqual([['+1']]);
    // The picker closes on pick, and the bar stops holding itself open.
    expect(wrapper.find('[data-testid="pick-plus-one"]').exists()).toBe(false);
    expect(wrapper.find('.wg-message-actions').attributes('data-open')).toBeUndefined();
  });

  it('hands the account to the picker, for its custom emoji', async () => {
    const wrapper = mount(MessageActionBar, { props: { subject: 'Noor Bakker', accountId: 'acc-1' } });
    await wrapper.find('[data-testid="message-action-react"]').trigger('click');

    expect(wrapper.findComponent({ name: 'EmojiPicker' }).attributes('account-id')).toBe('acc-1');
  });

  it('holds itself open while the picker is up, and while the caller is busy', async () => {
    const wrapper = mountBar();
    expect(wrapper.find('.wg-message-actions').attributes('data-open')).toBeUndefined();

    await wrapper.find('[data-testid="message-action-react"]').trigger('click');
    expect(wrapper.find('.wg-message-actions').attributes('data-open')).toBeDefined();

    await wrapper.find('[data-testid="message-action-react"]').trigger('click');
    await wrapper.setProps({ active: true });
    expect(wrapper.find('.wg-message-actions').attributes('data-open')).toBeDefined();
  });

  it('reports the reply button so a caller can hand focus back to it', () => {
    const wrapper = mountBar();
    const focus = vi.fn();
    const button = wrapper.find('[data-testid="message-action-reply"]').element as HTMLElement;
    button.focus = focus;

    (wrapper.vm as unknown as { focusReply: () => void }).focusReply();
    expect(focus).toHaveBeenCalled();
  });
});
