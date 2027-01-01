import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';

import { ON_A2, target, unreadIn } from './testTargets';
import UnreadCell from './UnreadCell.vue';

const CHANNELS = [target('algemeen'), target('random'), target('ops')];

function cell(unread: ReturnType<typeof unreadIn>, channels = CHANNELS, brief = false) {
  const wrapper = mount(UnreadCell, { props: { channels, unread, brief } });
  return {
    badges: wrapper.findAll('nldd-badge').map((b) => b.attributes('accessible-label')),
    text: wrapper.text(),
  };
}

describe('UnreadCell', () => {
  it('adds up what is unread, with the mentions apart', () => {
    const unread = unreadIn({ unread_count: 3, mention_count: 1 }, { channel_id: 'random', unread_count: 4 });
    expect(cell(unread).badges).toEqual(['1 vermelding', '7 ongelezen']);
    expect(cell(unread, [target('random')]).badges).toEqual(['4 ongelezen']);
  });

  it('shows the mentions alone when brief, and the rest when there are none', () => {
    const unread = unreadIn({ unread_count: 3, mention_count: 1 }, { channel_id: 'random', unread_count: 4 });
    expect(cell(unread, CHANNELS, true).badges).toEqual(['1 vermelding']);
    expect(cell(unread, [target('random')], true).badges).toEqual(['4 ongelezen']);
  });

  it('leaves out of a team what shows on Meelezen alone', () => {
    const unread = unreadIn(
      { unread_count: 3 },
      { channel_id: 'random', unread_count: 90, priority: 'feed' },
      { channel_id: 'ops', unread_count: 5, mention_count: 2, priority: 'feed' },
    );
    expect(cell(unread)).toEqual({ badges: ['2 vermeldingen', '8 ongelezen'], text: '' });
  });

  it('has a plain number when Meelezen is all there is', () => {
    const unread = unreadIn({ unread_count: 90, priority: 'feed' });
    expect(cell(unread)).toEqual({ badges: [], text: '90 ongelezen' });
  });

  it('has nothing for a channel that is read, or for its namesake on another server', () => {
    const unread = unreadIn({ ...ON_A2 }, { channel_id: 'elders' });
    expect(cell(unread)).toEqual({ badges: [], text: '' });
  });
});
