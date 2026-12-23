import { mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';

import type { AccountTarget } from '../../api/mmCompose';

const { push } = vi.hoisted(() => ({ push: vi.fn() }));

vi.mock('vue-router', async () => {
  const actual = await vi.importActual<typeof import('vue-router')>('vue-router');
  return {
    ...actual,
    useRouter: () => ({
      push,
      resolve: ({ params }: { params: { accountId: string; channelId: string } }) => ({
        href: `/kanalen/${params.accountId}/${params.channelId}`,
      }),
    }),
  };
});

import NameMatches from './NameMatches.vue';

function target(channelId: string, overrides: Partial<AccountTarget> = {}): AccountTarget {
  return {
    kind: 'channel',
    channel_id: channelId,
    channel_type: 'O',
    display_name: channelId,
    team_id: 't1',
    team_display_name: 'Digitale Overheid',
    avatar_version: 0,
    last_post_at: 0,
    last_viewed_at: 0,
    muted: false,
    accountId: 'a1',
    accountLabel: 'Rijksoverheid',
    ...overrides,
  };
}

const NOOR = target('dm-1', {
  kind: 'conversation',
  channel_type: 'D',
  display_name: 'Noor Bakker',
  username: 'noor',
  team_id: null,
  team_display_name: null,
});
const GROUP = target('gm-1', {
  kind: 'conversation',
  channel_type: 'G',
  display_name: 'Noor, Sam',
  team_id: null,
  team_display_name: null,
});
const NOTARY = target('ch-notaris', { display_name: 'Notarissen' });

function mountMatches(query: string, items: AccountTarget[], showServer = false) {
  return mount(NameMatches, { props: { query, items, showServer } });
}

function rows(wrapper: ReturnType<typeof mountMatches>) {
  return wrapper.findAll('nldd-list > nldd-list-item');
}

function names(wrapper: ReturnType<typeof mountMatches>): (string | undefined)[] {
  return rows(wrapper).map((row) => row.find('nldd-text-cell').attributes('text'));
}

describe('NameMatches', () => {
  beforeEach(() => vi.clearAllMocks());

  it.each(['', ' ', 'n', ' n ', '🙂', '"', '-', '*', '-noor'])(
    'shows nothing for %j: too little to match a name on',
    (query) => {
      const wrapper = mountMatches(query, [NOOR, GROUP, NOTARY]);
      expect(wrapper.find('[data-testid="name-matches"]').exists()).toBe(false);
      expect(wrapper.find('nldd-list').exists()).toBe(false);
    },
  );

  it('lists the channels and conversations whose name matches, from two characters', () => {
    const wrapper = mountMatches('no', [NOTARY, GROUP, NOOR, target('ch-other', { display_name: 'Algemeen' })]);

    expect(wrapper.find('h2').text()).toBe('Kanalen en gesprekken');
    expect(wrapper.find('nldd-list').attributes('accessible-label')).toBe('Kanalen en gesprekken');
    // A person before a group before a channel, as on Kanalen.
    expect(names(wrapper)).toEqual(['Noor Bakker', 'Noor, Sam', 'Notarissen']);
  });

  it('shows nothing when no name matches', () => {
    const wrapper = mountMatches('begroting', [NOOR, NOTARY]);
    expect(wrapper.find('[data-testid="name-matches"]').exists()).toBe(false);
  });

  it('draws a row like Kanalen does: an icon per kind, and where it lives', () => {
    const wrapper = mountMatches('no', [NOTARY, GROUP, NOOR]);
    const [person, group, channel] = rows(wrapper);

    expect(person.find('nldd-icon-cell').attributes('icon')).toBe('person');
    expect(person.find('nldd-text-cell').attributes('supporting-text')).toBe('@noor');
    expect(group.find('nldd-icon-cell').attributes('icon')).toBe('person-2');
    expect(group.find('nldd-text-cell').attributes('supporting-text')).toBe('Groepsgesprek');
    expect(channel.find('nldd-icon-cell').attributes('icon')).toBe('message-rectangle-text');
    expect(channel.find('nldd-text-cell').attributes('supporting-text')).toBe('Digitale Overheid');
  });

  it('names the server only when more than one is connected', () => {
    const elsewhere = target('ch-2', { display_name: 'Notulen', accountId: 'a2', accountLabel: 'Gemeente' });
    const one = mountMatches('not', [NOTARY, elsewhere], false);
    expect(one.find('nldd-text-cell').attributes('supporting-text')).toBe('Digitale Overheid');

    const two = mountMatches('not', [NOTARY, elsewhere], true);
    expect(two.findAll('nldd-text-cell').map((c) => c.attributes('supporting-text'))).toEqual([
      'Digitale Overheid, Rijksoverheid',
      'Digitale Overheid, Gemeente',
    ]);
  });

  it('keeps a channel with the same id on two servers apart', () => {
    const twin = target('ch-notaris', { display_name: 'Notarissen', accountId: 'a2', accountLabel: 'Gemeente' });
    const wrapper = mountMatches('notar', [NOTARY, twin], true);

    expect(rows(wrapper).map((r) => r.attributes('href'))).toEqual([
      '/kanalen/a1/ch-notaris',
      '/kanalen/a2/ch-notaris',
    ]);
  });

  it('opens the channel page on a plain click, and leaves a new-tab click to the link', () => {
    const wrapper = mountMatches('notar', [NOTARY]);
    const row = rows(wrapper)[0];
    expect(row.attributes('href')).toBe('/kanalen/a1/ch-notaris');

    // On the row itself: it carries the listener.
    const modified = new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true });
    row.element.dispatchEvent(modified);
    expect(modified.defaultPrevented).toBe(false);
    expect(push).not.toHaveBeenCalled();

    const plain = new MouseEvent('click', { bubbles: true, cancelable: true });
    row.element.dispatchEvent(plain);
    expect(plain.defaultPrevented).toBe(true);
    expect(push).toHaveBeenCalledWith({
      name: 'channel',
      params: { accountId: 'a1', channelId: 'ch-notaris' },
    });
  });

  it('matches every word whatever the case, non-ASCII and stray spaces included', () => {
    const een = target('ch-een', { display_name: 'Team Één 🙂' });
    expect(names(mountMatches('  ÉÉN   team ', [een, NOTARY]))).toEqual(['Team Één 🙂']);
    expect(names(mountMatches('één 🙂', [een, NOTARY]))).toEqual(['Team Één 🙂']);
    expect(mountMatches('team twee', [een]).find('nldd-list').exists()).toBe(false);
  });

  it('reads past the search syntax the field also takes', () => {
    const items = [NOTARY, target('ch-ao', { display_name: 'Algemeen overleg' })];

    expect(names(mountMatches('notar*', items))).toEqual(['Notarissen']);
    expect(names(mountMatches('"algemeen overleg"', items))).toEqual(['Algemeen overleg']);
    // An excluded word says nothing about a name.
    expect(names(mountMatches('overleg -algemeen', items))).toEqual(['Algemeen overleg']);
  });

  it('finds a person by the "@name" its row shows', () => {
    expect(names(mountMatches('@noor', [NOOR, NOTARY]))).toEqual(['Noor Bakker']);
    expect(names(mountMatches('bakker @Noor*', [NOOR, NOTARY]))).toEqual(['Noor Bakker']);
    // The "@" does not count towards the two characters.
    expect(mountMatches('@n', [NOOR, NOTARY]).find('nldd-list').exists()).toBe(false);
  });

  it('survives a very long query', () => {
    expect(names(mountMatches('notaris '.repeat(500), [NOTARY, NOOR]))).toEqual(['Notarissen']);
    expect(mountMatches('x'.repeat(5000), [NOTARY]).find('nldd-list').exists()).toBe(false);
  });

  it('focuses its first row when asked, and says whether there was one', async () => {
    const wrapper = mountMatches('no', [NOTARY, NOOR]);
    const focus = vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(() => {});
    try {
      expect(wrapper.vm.focusFirst()).toBe(true);
      expect(focus.mock.contexts).toEqual([rows(wrapper)[0].element]);

      await wrapper.setProps({ query: 'begroting' });
      expect(wrapper.vm.focusFirst()).toBe(false);
      expect(focus).toHaveBeenCalledTimes(1);
    } finally {
      focus.mockRestore();
    }
  });

  describe('for a screen reader', () => {
    const status = (wrapper: ReturnType<typeof mountMatches>) =>
      wrapper.find('[role="status"]').text();
    const pause = async (ms = 600) => {
      vi.advanceTimersByTime(ms);
      await nextTick();
    };

    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it('says how many names match, all of them and not only the rows shown', async () => {
      const many = Array.from({ length: 30 }, (_, i) => target(`ch-${i}`, { display_name: `Kanaal ${i}` }));
      const wrapper = mountMatches('kanaal', many);
      expect(status(wrapper)).toBe('30 kanalen en gesprekken');

      await wrapper.setProps({ query: 'kanaal 29' });
      await pause();
      expect(status(wrapper)).toBe('1 kanaal of gesprek');
    });

    // Mounted before the first match: a live region added with its text is not spoken.
    it('is there before a name matches, and empty when none does', async () => {
      const wrapper = mountMatches('', [NOOR]);
      const region = wrapper.find('[role="status"]');
      expect(region.exists()).toBe(true);
      expect(region.text()).toBe('');

      await wrapper.setProps({ query: 'noor' });
      await pause();
      expect(wrapper.find('[role="status"]').element).toBe(region.element);
      expect(status(wrapper)).toBe('1 kanaal of gesprek');

      await wrapper.setProps({ query: 'begroting' });
      expect(status(wrapper)).toBe('');
    });

    it('waits for a pause in the typing, while the list follows every key', async () => {
      const wrapper = mountMatches('', [NOOR, GROUP, NOTARY]);
      await wrapper.setProps({ query: 'no' });
      expect(rows(wrapper)).toHaveLength(3);
      await pause(599);
      expect(status(wrapper)).toBe('');

      await wrapper.setProps({ query: 'noor' });
      expect(rows(wrapper)).toHaveLength(2);
      await pause(599);
      expect(status(wrapper)).toBe('');

      await pause(1);
      expect(status(wrapper)).toBe('2 kanalen en gesprekken');
    });

    it('waits on while the typing goes on and the count stays', async () => {
      const wrapper = mountMatches('', [NOOR]);
      await wrapper.setProps({ query: 'no' });
      await pause(400);
      await wrapper.setProps({ query: 'noo' });
      await pause(400);
      expect(status(wrapper)).toBe('');

      await pause(200);
      expect(status(wrapper)).toBe('1 kanaal of gesprek');
    });

    it('says nothing of a count that was gone before the pause was over', async () => {
      const wrapper = mountMatches('', [NOOR]);
      await wrapper.setProps({ query: 'noor' });
      await wrapper.setProps({ query: '' });
      await pause(5000);
      expect(status(wrapper)).toBe('');
    });

    it('leaves no timer behind', async () => {
      const wrapper = mountMatches('', [NOOR]);
      await wrapper.setProps({ query: 'noor' });
      expect(vi.getTimerCount()).toBe(1);
      wrapper.unmount();
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  describe('with more matches than fit', () => {
    const many = Array.from({ length: 40 }, (_, i) => target(`ch-${i}`, { display_name: `Kanaal ${i}` }));

    it('shows ten and offers the rest', async () => {
      const wrapper = mountMatches('kanaal', many);
      expect(rows(wrapper)).toHaveLength(10);

      const more = wrapper.find('nldd-button');
      expect(more.attributes('text')).toBe('Toon meer');
      expect(more.attributes('accessible-label')).toBe('Toon meer kanalen en gesprekken');

      await more.trigger('click');
      expect(rows(wrapper)).toHaveLength(30);
      expect(wrapper.find('nldd-button').exists()).toBe(true);

      await wrapper.find('nldd-button').trigger('click');
      expect(rows(wrapper)).toHaveLength(40);
      expect(wrapper.find('nldd-button').exists()).toBe(false);
    });

    it('moves focus to the first new row, since the button moved away', async () => {
      const wrapper = mountMatches('kanaal', many);
      const focused: (string | null)[] = [];
      const original = HTMLElement.prototype.focus;
      HTMLElement.prototype.focus = function focus(this: HTMLElement) {
        focused.push(this.getAttribute('href'));
      };
      try {
        await wrapper.find('nldd-button').trigger('click');
        await nextTick();
      } finally {
        HTMLElement.prototype.focus = original;
      }
      expect(focused).toEqual(['/kanalen/a1/ch-10']);
    });

    it('goes back to ten when the query changes', async () => {
      const wrapper = mountMatches('kanaal', many);
      await wrapper.find('nldd-button').trigger('click');
      expect(rows(wrapper)).toHaveLength(30);

      await wrapper.setProps({ query: 'kanaal 1' });
      expect(rows(wrapper)).toHaveLength(10);
    });

    it('offers no button for exactly ten', () => {
      const wrapper = mountMatches('kanaal', many.slice(0, 10));
      expect(rows(wrapper)).toHaveLength(10);
      expect(wrapper.find('nldd-button').exists()).toBe(false);
    });
  });
});
