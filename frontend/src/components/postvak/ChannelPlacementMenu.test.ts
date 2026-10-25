import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { mount } from '@vue/test-utils';
import { flushPromises } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { PostvakRowData } from '../../api/unread';

const { setTriage, clearTriage, setAutoFollow, showStatusNotification, focusAdjacentCard } = vi.hoisted(() => ({
  setTriage: vi.fn(),
  clearTriage: vi.fn(),
  setAutoFollow: vi.fn(),
  showStatusNotification: vi.fn(),
  focusAdjacentCard: vi.fn(),
}));

vi.mock('../../api/unread', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api/unread')>()),
  useSetTriage: () => ({ mutateAsync: setTriage }),
  useClearTriage: () => ({ mutateAsync: clearTriage }),
  useSetAutoFollowThreads: () => ({ mutateAsync: setAutoFollow }),
}));
vi.mock('../../lib/statusNotification', () => ({ showStatusNotification }));
vi.mock('../../composables/useCardKeyboardNav', () => ({ focusAdjacentCard }));
vi.mock('../notifications', () => ({ notificationBus: { add: vi.fn() } }));

import { notificationBus } from '../notifications';

import ChannelPlacementMenu from './ChannelPlacementMenu.vue';

function makeRow(overrides: Partial<PostvakRowData> = {}): PostvakRowData {
  return {
    channel_id: 'c1',
    channel_type: 'O',
    display_name: 'algemeen',
    team_id: 't1',
    team_display_name: 'Digitale Overheid',
    unread_count: 3,
    mention_count: 0,
    muted: false,
    threads: [],
    participant_ids: [],
    priority: 'top',
    priority_source: 'sidebar',
    last_activity_at: 1000,
    accountId: 'a1',
    ...overrides,
  };
}

function select(wrapper: ReturnType<typeof mount>, value: string): void {
  const item = wrapper.find(`nldd-menu-item[value="${value}"]`).element;
  const event = new CustomEvent('select', { bubbles: true });
  Object.defineProperty(event, 'target', { value: item });
  // Dispatched on the element that carries the handler: events do not reliably
  // bubble through an nldd-* ancestor in happy-dom.
  wrapper.find('nldd-menu').element.dispatchEvent(event);
}

beforeEach(() => {
  vi.clearAllMocks();
  setTriage.mockResolvedValue({});
  clearTriage.mockResolvedValue({ cleared: true });
  setAutoFollow.mockResolvedValue({});
});

describe('ChannelPlacementMenu', () => {
  it('shows the heading and marks the current placement as selected', () => {
    const onPostvak = mount(ChannelPlacementMenu, { props: { row: makeRow({ priority: 'top' }) } });
    expect(onPostvak.find('nldd-menu-group').attributes('text')).toBe('Berichten afleveren in');
    expect(onPostvak.find('nldd-menu-item[value="top"]').attributes('selected')).toBe('true');
    expect(onPostvak.find('nldd-menu-item[value="feed"]').attributes('selected')).toBeUndefined();

    const onMeelezen = mount(ChannelPlacementMenu, {
      props: { row: makeRow({ priority: 'feed' }) },
    });
    expect(onMeelezen.find('nldd-menu-item[value="feed"]').attributes('selected')).toBe('true');
    expect(onMeelezen.find('nldd-menu-item[value="top"]').attributes('selected')).toBeUndefined();
  });

  it('both radio items are radio-typed, so an unselected one carries no stray selected="false"', () => {
    const wrapper = mount(ChannelPlacementMenu, { props: { row: makeRow({ priority: 'top' }) } });
    expect(wrapper.find('nldd-menu-item[value="top"]').attributes('type')).toBe('radio');
    expect(wrapper.find('nldd-menu-item[value="feed"]').attributes('type')).toBe('radio');
    // A bound `:selected="false"` becomes the attribute string "false", which
    // NLDD reads as true - the falsy branch must be `undefined` instead.
    expect(wrapper.find('nldd-menu-item[value="feed"]').attributes('selected')).toBeUndefined();
  });

  it('offers to hand the channel back only when the user overruled the sidebar', () => {
    const seeded = mount(ChannelPlacementMenu, {
      props: { row: makeRow({ priority_source: 'sidebar' }) },
    });
    expect(seeded.find('nldd-menu-item[value="clear"]').exists()).toBe(false);

    const overruled = mount(ChannelPlacementMenu, {
      props: { row: makeRow({ priority_source: 'channel_rule' }) },
    });
    expect(overruled.find('nldd-menu-item[value="clear"]').exists()).toBe(true);
    // An action, not a third place a channel can be: it stays out of the group.
    expect(overruled.find('nldd-menu-group nldd-menu-item[value="clear"]').exists()).toBe(false);
    // The row itself cannot show that Mattermost no longer moves it.
    expect(overruled.text()).toContain('Je Mattermost-instellingen verplaatsen');
  });

  // The default needs no explaining; only a placement of the user's own has a
  // consequence the row cannot show.
  it('adds a footer line only when the user placed the channel', () => {
    const seeded = mount(ChannelPlacementMenu, {
      props: { row: makeRow({ priority_source: 'sidebar' }) },
    });
    expect(seeded.find('p[slot="footer"]').exists()).toBe(false);

    const overruled = mount(ChannelPlacementMenu, {
      props: { row: makeRow({ priority_source: 'channel_rule' }) },
    });
    expect(overruled.text()).toContain('Je hebt dit kanaal zelf geplaatst.');
  });

  it('says a muted channel sits in Meelezen because of the mute', () => {
    const muted = mount(ChannelPlacementMenu, {
      props: { row: makeRow({ priority: 'feed', priority_source: 'muted', muted: true }) },
    });
    expect(muted.find('p[slot="footer"]').text()).toContain('in Mattermost hebt gedempt');
  });

  it('hides a channel and says where to find it again', async () => {
    const wrapper = mount(ChannelPlacementMenu, { props: { row: makeRow({ priority: 'feed' }) } });
    expect(wrapper.find('nldd-menu-group nldd-menu-item[value="hidden"]').attributes('text')).toBe('Verborgen kanalen');

    select(wrapper, 'hidden');
    await flushPromises();

    expect(setTriage).toHaveBeenCalledWith({ accountId: 'a1', channelId: 'c1', priority: 'hidden' });
    const { message } = showStatusNotification.mock.calls[0][0];
    expect(message).toContain('algemeen staat nu bij Verborgen kanalen in Instellingen.');
    expect(message).toContain('Instellingen');
  });

  it('picking the other placement calls the set mutation and says where it went', async () => {
    const wrapper = mount(ChannelPlacementMenu, { props: { row: makeRow({ priority: 'top' }) } });
    select(wrapper, 'feed');
    await flushPromises();

    expect(setTriage).toHaveBeenCalledWith({ accountId: 'a1', channelId: 'c1', priority: 'feed' });
    expect(showStatusNotification.mock.calls[0]![0].message).toContain('Meelezen');
    // The row leaves the page with the focus it held.
    expect(focusAdjacentCard).toHaveBeenCalledWith('a1-c1');
  });

  it('picking the already-selected placement does nothing', async () => {
    const wrapper = mount(ChannelPlacementMenu, { props: { row: makeRow({ priority: 'top' }) } });
    select(wrapper, 'top');
    await flushPromises();

    expect(setTriage).not.toHaveBeenCalled();
    expect(showStatusNotification).not.toHaveBeenCalled();
  });

  it('undoes a move by putting the placement back the way it stood', async () => {
    const seeded = mount(ChannelPlacementMenu, {
      props: { row: makeRow({ priority: 'top', priority_source: 'sidebar' }) },
    });
    select(seeded, 'feed');
    await flushPromises();
    // Nothing of the user's was there before, so undo hands it back to the
    // sidebar rather than writing an override it never had.
    showStatusNotification.mock.calls[0]![0].undo();
    expect(clearTriage).toHaveBeenCalledWith({ accountId: 'a1', channelId: 'c1' });

    vi.clearAllMocks();
    setTriage.mockResolvedValue({});
    const overruled = mount(ChannelPlacementMenu, {
      props: { row: makeRow({ priority: 'feed', priority_source: 'channel_rule' }) },
    });
    select(overruled, 'top');
    await flushPromises();
    showStatusNotification.mock.calls[0]![0].undo();
    expect(setTriage).toHaveBeenLastCalledWith({
      accountId: 'a1',
      channelId: 'c1',
      priority: 'feed',
    });
  });

  // Undo runs seconds after the mutation invalidated the unread query, so by
  // then the row prop carries the new placement. Reading it there would undo
  // the move into itself.
  it('undoes the placement the row had before the move, not the one it has now', async () => {
    const wrapper = mount(ChannelPlacementMenu, {
      props: { row: makeRow({ priority: 'top', priority_source: 'sidebar' }) },
    });
    select(wrapper, 'feed');
    await flushPromises();

    await wrapper.setProps({ row: makeRow({ priority: 'feed', priority_source: 'channel_rule' }) });
    showStatusNotification.mock.calls[0]![0].undo();
    await flushPromises();

    expect(clearTriage).toHaveBeenCalledWith({ accountId: 'a1', channelId: 'c1' });
    expect(setTriage).toHaveBeenCalledTimes(1);
  });

  it('clears the override, and undo writes the same override back', async () => {
    const wrapper = mount(ChannelPlacementMenu, {
      props: { row: makeRow({ priority: 'feed', priority_source: 'channel_rule' }) },
    });
    select(wrapper, 'clear');
    await flushPromises();

    expect(clearTriage).toHaveBeenCalledWith({ accountId: 'a1', channelId: 'c1' });
    expect(showStatusNotification.mock.calls[0]![0].message).toBe('Mattermost bepaalt weer waar algemeen staat.');

    showStatusNotification.mock.calls[0]![0].undo();
    expect(setTriage).toHaveBeenCalledWith({ accountId: 'a1', channelId: 'c1', priority: 'feed' });
  });

  it('says a failed move failed, and offers no undo for it', async () => {
    setTriage.mockRejectedValue(new Error('nope'));
    const wrapper = mount(ChannelPlacementMenu, { props: { row: makeRow({ priority: 'top' }) } });
    select(wrapper, 'feed');
    await flushPromises();

    expect(showStatusNotification).not.toHaveBeenCalled();
    expect(vi.mocked(notificationBus.add).mock.calls[0]![0].message).toContain('mislukt');
  });

  it('shows the channel\'s auto-follow setting as a checkbox item of its own', () => {
    const off = mount(ChannelPlacementMenu, { props: { row: makeRow() } });
    const item = off.find('nldd-menu-item[value="auto-follow"]');
    expect(item.attributes('type')).toBe('checkbox');
    expect(item.attributes('selected')).toBeUndefined();
    // Not a place a channel can be delivered to.
    expect(off.findAll('nldd-menu-group')[0]!.find('[value="auto-follow"]').exists()).toBe(false);

    const on = mount(ChannelPlacementMenu, {
      props: { row: makeRow({ auto_follow_threads: true }) },
    });
    expect(on.find('nldd-menu-item[value="auto-follow"]').attributes('selected')).toBe('true');
  });

  it('flips auto-follow and offers the inverse as undo', async () => {
    const wrapper = mount(ChannelPlacementMenu, {
      props: { row: makeRow({ auto_follow_threads: false }) },
    });
    select(wrapper, 'auto-follow');
    await flushPromises();

    expect(setAutoFollow).toHaveBeenCalledWith({ accountId: 'a1', channelId: 'c1', enabled: true });
    expect(showStatusNotification.mock.calls[0]![0].message).toContain('Nieuwe antwoorden in algemeen');
    // Placement is untouched: this is Mattermost's setting, not ours.
    expect(setTriage).not.toHaveBeenCalled();

    showStatusNotification.mock.calls[0]![0].undo();
    expect(setAutoFollow).toHaveBeenLastCalledWith({
      accountId: 'a1',
      channelId: 'c1',
      enabled: false,
    });
  });

  it('turns auto-follow off when it is on', async () => {
    const wrapper = mount(ChannelPlacementMenu, {
      props: { row: makeRow({ auto_follow_threads: true }) },
    });
    select(wrapper, 'auto-follow');
    await flushPromises();

    expect(setAutoFollow).toHaveBeenCalledWith({ accountId: 'a1', channelId: 'c1', enabled: false });
    expect(showStatusNotification.mock.calls[0]![0].message).toContain('niet meer automatisch');
  });

  it('says a failed auto-follow write failed, and keeps showing the stored setting', async () => {
    setAutoFollow.mockRejectedValue(new Error('nope'));
    const wrapper = mount(ChannelPlacementMenu, { props: { row: makeRow() } });
    select(wrapper, 'auto-follow');
    await flushPromises();

    expect(showStatusNotification).not.toHaveBeenCalled();
    expect(vi.mocked(notificationBus.add).mock.calls[0]![0].message).toContain('mislukt');
    expect(wrapper.find('nldd-menu-item[value="auto-follow"]').attributes('selected')).toBeUndefined();
  });

  // The override consequence text states a real effect (the sidebar no longer
  // moves this channel), not a label for other text - the secondary colour is
  // reserved for the latter (the sidebar-derived footer line uses it instead).
  it('does not dim the consent-relevant override footer text', () => {
    const path = join(import.meta.dirname, 'ChannelPlacementMenu.vue');
    const source = readFileSync(path, 'utf-8');
    expect(source).toMatch(/\.note\s*{[^}]*}/);
    expect(source).not.toMatch(/\.note\s*{[^}]*content-secondary-color/);
  });
});
