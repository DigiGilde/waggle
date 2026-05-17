import { defineComponent, h } from 'vue';
import { mount } from '@vue/test-utils';
import { describe, it, expect, vi } from 'vitest';

import { useMentionPopover } from './useMentionPopover';
import type { MentionMap, ResolvedMention } from '../lib/mentions';

function rm(username: string, displayName: string): ResolvedMention {
  return {
    username,
    userId: `id-${username}`,
    displayName,
    position: '',
    avatarVersion: 0,
    url: null,
  };
}

const map: MentionMap = { alice: rm('alice', 'Alice A') };

const Host = defineComponent({
  setup() {
    const { popover, bind, close } = useMentionPopover(() => map);
    return { popover, bind, close };
  },
  render() {
    return h('div', { ref: this.bind as unknown as string }, [
      h('button', {
        type: 'button',
        class: 'mm-mention',
        'data-mm-user': 'alice',
      }, '@Alice A'),
      h('span', { class: 'plain' }, 'not a mention'),
      // a special keyword: .mm-mention but no data-mm-user
      h('span', { class: 'mm-mention mm-special' }, '@here'),
    ]);
  },
});

describe('useMentionPopover', () => {
  it('opens the popover for a resolved mention click and toggles closed', async () => {
    const w = mount(Host);
    const mention = w.get('button.mm-mention[data-mm-user]');

    await mention.trigger('click');
    expect(w.vm.popover).not.toBeNull();
    expect(w.vm.popover!.user.displayName).toBe('Alice A');
    expect(w.vm.popover!.anchor).toBe(mention.element);

    // Clicking the same mention again toggles it shut.
    await mention.trigger('click');
    expect(w.vm.popover).toBeNull();
  });

  it('ignores clicks that are not on a data-mm-user mention', async () => {
    const w = mount(Host);
    await w.get('.plain').trigger('click');
    expect(w.vm.popover).toBeNull();
    // .mm-mention without data-mm-user (e.g. a special) is ignored too.
    await w.get('.mm-mention.mm-special').trigger('click');
    expect(w.vm.popover).toBeNull();
  });

  it('close() clears the popover', async () => {
    const w = mount(Host);
    await w.get('button.mm-mention[data-mm-user]').trigger('click');
    expect(w.vm.popover).not.toBeNull();
    w.vm.close();
    expect(w.vm.popover).toBeNull();
  });

  it('stops Enter/Space from bubbling to a card-level keydown handler', async () => {
    const outer = vi.fn();
    const Parent = defineComponent({
      components: { Host },
      setup() {
        return { outer };
      },
      // Mirrors CardRow: a card-level @keydown that would open the modal.
      template: '<div @keydown="outer"><Host /></div>',
    });
    const w = mount(Parent);

    // Enter on the mention button must NOT reach the card handler...
    await w.get('button.mm-mention[data-mm-user]').trigger('keydown', { key: 'Enter' });
    expect(outer).not.toHaveBeenCalled();
    await w.get('button.mm-mention[data-mm-user]').trigger('keydown', { key: ' ' });
    expect(outer).not.toHaveBeenCalled();

    // ...but a keydown elsewhere still bubbles normally.
    await w.get('.plain').trigger('keydown', { key: 'Enter' });
    expect(outer).toHaveBeenCalledTimes(1);
  });
});
