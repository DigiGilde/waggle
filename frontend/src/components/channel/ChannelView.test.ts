import { ref, shallowRef } from 'vue';
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AccountStatusResponse, ChannelHeader, ThreadMessage } from '../../types/api';

const { runWrites, useChannelHistory, push, replace, back, historyEntry, accounts } = vi.hoisted(() => ({
  runWrites: vi.fn(),
  useChannelHistory: vi.fn(),
  push: vi.fn(),
  replace: vi.fn(),
  back: vi.fn(),
  historyEntry: { back: null as string | null },
  accounts: { value: [] as unknown[] },
}));

vi.mock('../../api/channels', () => ({ useChannelHistory }));
vi.mock('../../composables/useCursorWrites', () => ({
  useCursorWrites: (where: () => unknown) => ({
    channelUnboundedWrite: () => ({ channel: where() }),
    threadWrite: (id: string, timestamp: number) => ({ id, timestamp }),
    runWrites,
  }),
}));
vi.mock('../../api/hooks', async () => {
  const { computed } = await import('vue');
  return { useMattermostAccounts: () => ({ mattermostAccounts: computed(() => accounts.value) }) };
});
vi.mock('vue-router', () => ({
  useRouter: () => ({
    push,
    replace,
    back,
    resolve: (to: { params?: { accountId: string; channelId: string } }) => ({
      href: to.params ? `/kanalen/${to.params.accountId}/${to.params.channelId}` : '/kanalen',
    }),
    options: { history: { state: historyEntry } },
    afterEach: () => () => {},
    onError: () => () => {},
  }),
}));
vi.mock('../PageBanners.vue', () => ({ default: { name: 'PageBanners', template: '<div />' } }));
vi.mock('./ChannelMessages.vue', () => ({
  default: {
    name: 'ChannelMessages',
    props: [
      'accountId',
      'channel',
      'messages',
      'hasUnread',
      'collapsedThreads',
      'currentUser',
      'hasEarlier',
      'loadingEarlier',
      'earlierFailed',
      'anchorId',
      'anchorRootId',
      'hasLater',
      'loadingLater',
      'laterFailed',
    ],
    emits: ['loadEarlier', 'loadLater'],
    template: '<div data-testid="messages"><slot name="end" /></div>',
  },
}));
// The editor element does not boot in happy-dom. What it is handed is the test.
vi.mock('../composer/ReplyComposer.vue', () => ({
  default: {
    name: 'ReplyComposer',
    props: ['target'],
    emits: ['sent', 'scheduled'],
    setup(_: unknown, { expose }: { expose: (exposed: Record<string, unknown>) => void }) {
      const instance = ++composerInstances;
      expose({ focus: () => focused.push(instance) });
      return { instance };
    },
    template: '<div :data-instance="instance"><button data-testid="field" /></div>',
  },
}));

let composerInstances = 0;
/** The composer instances that were handed focus, in order. */
const focused: number[] = [];

import { ApiError } from '../../api/client';
import {
  _resetDelayedSendForTests,
  cancelDelayedSend,
  scheduleDelayedSend,
  SEND_UNDO_WINDOW_MS,
} from '../../lib/delayedSend';
import { EMPTY_FILTERS } from '../../lib/searchFilters';
import { resetSearchSession, useSearchSession } from '../../stores/searchSession';
import { _resetNotificationsForTests, useNotificationList } from '../notifications';

import ChannelView from './ChannelView.vue';
import { unreadIn } from './testTargets';

const CHANNEL: ChannelHeader = {
  channel_id: 'c1',
  channel_type: 'P',
  display_name: 'Algemeen',
  participant_ids: [],
  team_id: 't1',
  team_display_name: 'Rijk',
  team_name: 'rijk',
  archived: false,
};

function account(id: string, label: string): AccountStatusResponse {
  return {
    id,
    provider: 'mattermost',
    connected: true,
    label,
    base_url: 'https://mm.example',
    username: 'sam',
    status: 'ok',
    status_detail: null,
    last_verified_at: '2026-01-01T00:00:00Z',
  };
}

function historyState() {
  return {
    channel: shallowRef<ChannelHeader | null>(null),
    collapsedThreads: ref(true),
    currentUser: ref({ user_id: 'me', username: 'me', display_name: 'Ik', avatar_version: 0, mine: true }),
    messages: shallowRef<ThreadMessage[]>([]),
    hasEarlier: ref(true),
    anchorPostId: ref<string | null>(null),
    hasLater: ref(false),
    isLoading: ref(false),
    isFetching: ref(false),
    error: shallowRef<Error | null>(null),
    isStale: ref(false),
    isLoadingEarlier: ref(false),
    earlierFailed: ref(false),
    loadEarlier: vi.fn(),
    isLoadingLater: ref(false),
    laterFailed: ref(false),
    loadLater: vi.fn(),
    refetch: vi.fn(),
  };
}

let history: ReturnType<typeof historyState>;

function mountView(options: { attachTo?: HTMLElement; anchorId?: string } = {}) {
  const { anchorId, ...rest } = options;
  return mount(ChannelView, { props: { accountId: 'a1', channelId: 'c1', anchorId, hiddenPanels: [] }, ...rest });
}

/** A message sent from this channel's own field, as the composer starts one. */
function startSend(fire: () => Promise<unknown> = () => Promise.resolve()): void {
  scheduleDelayedSend({
    key: 'channel:a1:c1',
    message: 'Bericht verzonden',
    fire,
    onCancel: () => {},
    onError: () => {},
  });
}

/** The line under the name. NLDD draws it from the title's own attribute, so
 *  it shares the title's column instead of needing one of its own. */
function supportingText(wrapper: ReturnType<typeof mountView>): string | undefined {
  return wrapper.find('nldd-title').attributes('supporting-text');
}

beforeEach(() => {
  history = historyState();
  useChannelHistory.mockReset();
  useChannelHistory.mockImplementation(() => history);
  push.mockReset();
  replace.mockReset();
  back.mockReset();
  historyEntry.back = null;
  accounts.value = [account('a1', 'Rijksoverheid')];
  document.title = 'Kanaal - Waggle';
  focused.length = 0;
  _resetDelayedSendForTests();
  _resetNotificationsForTests();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('ChannelView', () => {
  it('asks for the channel the route names', () => {
    mountView();
    expect(useChannelHistory).toHaveBeenCalledWith('a1', 'c1', undefined);
  });

  it('holds the place of the name and the messages while they load', () => {
    history.isLoading.value = true;
    const wrapper = mountView();

    expect(wrapper.find('h1').text()).toBe('Kanaal');
    expect(wrapper.find('nldd-activity-indicator').attributes('text')).toBe('Berichten laden...');
    expect(wrapper.find('[data-testid="messages"]').exists()).toBe(false);
    expect(supportingText(wrapper)).toBeUndefined();
    expect(document.title).toBe('Kanaal - Waggle');
  });

  describe('"Alles gelezen"', () => {
    beforeEach(() => {
      history.channel.value = CHANNEL;
      runWrites.mockReset();
    });

    const props = { accountId: 'a1', channelId: 'c1', hiddenPanels: [] };
    const [row] = unreadIn({ channel_id: 'c1', threads: [{ id: 'root-1' }], last_activity_at: 5000 }).values();
    const readAll = (view: ReturnType<typeof mountView>) => view.find('[data-testid="channel-read-all"]');

    it('is there only when something is unread', async () => {
      const view = mount(ChannelView, { props });
      expect(readAll(view).exists()).toBe(false);
      await view.setProps({ unread: row });
      expect(readAll(view).attributes('text')).toBe('Alles gelezen');
    });

    it('is not there while the channel goes on after what is shown', () => {
      history.hasLater.value = true;
      const view = mount(ChannelView, { props: { ...props, unread: row } });
      expect(readAll(view).exists()).toBe(false);
      expect(view.getComponent({ name: 'ChannelMessages' }).props('hasUnread')).toBe(false);
    });

    it('moves the cursor of the channel and of every thread in it that counts', async () => {
      let done = () => {};
      runWrites.mockReturnValue(new Promise<void>((resolve) => (done = resolve)));
      const view = mount(ChannelView, { props: { ...props, unread: row } });
      await readAll(view).trigger('click');
      await readAll(view).trigger('click');
      expect(runWrites.mock.calls).toEqual([
        [[{ channel: { accountId: 'a1', channelId: 'c1' } }, { id: 'root-1', timestamp: 5000 }]],
      ]);
      expect(readAll(view).attributes('loading')).toBe('true');

      done();
      await flushPromises();
      expect(readAll(view).attributes('loading')).toBeUndefined();
    });

    it('leaves focus above the composer when it goes', async () => {
      const view = mount(ChannelView, { props: { ...props, unread: row }, attachTo: document.body });
      runWrites.mockImplementation(() => view.setProps({ unread: undefined }));
      const button = readAll(view).element as HTMLElement;
      button.tabIndex = 0;
      button.focus();
      await readAll(view).trigger('click');
      await flushPromises();
      expect(readAll(view).exists()).toBe(false);
      expect(document.activeElement?.contains(view.getComponent({ name: 'ReplyComposer' }).element)).toBe(true);
      expect(document.activeElement).not.toBe(document.body);
      view.unmount();
    });
  });

  describe('the panels beside it', () => {
    const barOf = (props: Partial<InstanceType<typeof ChannelView>['$props']>) =>
      mount(ChannelView, { props: { accountId: 'a1', channelId: 'c1', hiddenPanels: [], ...props } });

    it('has the panels that were hidden', () => {
      const buttons = barOf({ hiddenPanels: ['teams', 'channels'] }).findAll('[slot="header"] [data-panel-button]');
      expect(buttons.map((b) => b.attributes('data-panel-button'))).toEqual(['menu', 'teams channels']);
    });

    it('has the one it has no room for', () => {
      const buttons = barOf({ sheetPanel: 'channels' }).findAll('[slot="header"] [data-panel-button]');
      expect(buttons.map((b) => b.attributes('data-panel-button'))).toEqual(['menu', 'channels']);
    });
  });

  describe('a loaded channel', () => {
    beforeEach(() => {
      history.channel.value = CHANNEL;
    });

    // The tab title stays the route's: a name set there outlives the visit in
    // the browser history.
    it('is named in the heading, not in the tab, with its team under it', () => {
      const wrapper = mountView();
      expect(wrapper.find('h1').text()).toBe('Algemeen');
      expect(document.title).toBe('Kanaal - Waggle');
      expect(supportingText(wrapper)).toBe('Rijk');
    });

    it('is named in the bar that takes over from the heading', () => {
      const wrapper = mountView();
      const bar = wrapper.get('nldd-top-title-bar');
      expect(bar.attributes('text')).toBe('Algemeen');
      expect(bar.attributes('collapse-anchor')).toBe(wrapper.get('h1').attributes('id'));
    });

    it('names the server too once there is more than one', () => {
      accounts.value = [account('a1', 'Rijksoverheid'), account('a2', 'Community')];
      const wrapper = mountView();
      expect(supportingText(wrapper)).toBe('Rijk, Rijksoverheid');
    });

    it('calls a direct message and a group conversation what they are', () => {
      history.channel.value = { ...CHANNEL, channel_type: 'D', display_name: 'Noor Bakker', team_display_name: null };
      expect(supportingText(mountView())).toBe('Direct bericht');

      history.channel.value = { ...CHANNEL, channel_type: 'G', display_name: 'Noor, Alex', team_display_name: null };
      expect(supportingText(mountView())).toBe('Groepsgesprek');
    });

    describe('"Zoek in dit kanaal"', () => {
      const session = useSearchSession();
      const button = (wrapper: ReturnType<typeof mountView>) => wrapper.find('[data-testid="channel-search"]');

      beforeEach(() => resetSearchSession());

      it('sits at the end of the title line, named after what is searched', () => {
        const channelButton = button(mountView());
        expect(channelButton.attributes('slot')).toBe('end');
        expect(channelButton.element.parentElement?.tagName).toBe('NLDD-TITLE');
        expect(channelButton.attributes('text')).toBe('Zoek in dit kanaal');
        expect(channelButton.attributes('start-icon')).toBe('magnifier');

        for (const channel_type of ['D', 'G'] as const) {
          history.channel.value = { ...CHANNEL, channel_type, team_display_name: null };
          expect(button(mountView()).attributes('text')).toBe('Zoek in dit gesprek');
        }
      });

      it('opens the search page with this channel as the only filter, and nothing of a search before', async () => {
        session.terms.value = 'notaris';
        session.filters.value = { ...EMPTY_FILTERS, onlyMine: true, period: 'last-month' };

        await button(mountView()).trigger('click');
        expect(session.terms.value).toBe('');
        expect(session.filters.value).toEqual({
          ...EMPTY_FILTERS,
          channels: [{ accountId: 'a1', channelId: 'c1', label: 'Algemeen' }],
        });
        expect(session.submitted.value).toBeNull();
        expect(push).toHaveBeenCalledWith({ name: 'search' });
      });

      it('is not offered before the channel is known, or for one without a name', () => {
        history.channel.value = null;
        expect(button(mountView()).exists()).toBe(false);

        history.channel.value = { ...CHANNEL, display_name: '' };
        expect(button(mountView()).exists()).toBe(false);
      });
    });

    it('hands the messages what the history holds, and pages back on request', async () => {
      history.isLoadingEarlier.value = true;
      const wrapper = mountView();
      const messages = wrapper.findComponent({ name: 'ChannelMessages' });

      expect(messages.props()).toMatchObject({
        accountId: 'a1',
        channel: CHANNEL,
        messages: [],
        collapsedThreads: true,
        hasEarlier: true,
        loadingEarlier: true,
        earlierFailed: false,
      });
      expect(messages.props('currentUser')).toMatchObject({ user_id: 'me' });

      messages.vm.$emit('loadEarlier');
      expect(history.loadEarlier).toHaveBeenCalledTimes(1);
    });

    it('opens at the newest message: no message to show, nothing later to page to', () => {
      const wrapper = mountView();
      const messages = wrapper.findComponent({ name: 'ChannelMessages' });

      expect(messages.props('anchorId')).toBeUndefined();
      expect(messages.props('anchorRootId')).toBeNull();
      expect(messages.props('hasLater')).toBe(false);
      expect(wrapper.find('[data-testid="channel-to-latest"]').exists()).toBe(false);
    });

    it('takes a message in place, addressed to this channel and no other', () => {
      const wrapper = mountView();
      const composer = wrapper.findComponent({ name: 'ReplyComposer' });

      expect(composer.attributes('data-testid')).toBe('channel-compose');
      expect(composer.props('target')).toMatchObject({
        key: 'channel:a1:c1',
        accessibleLabel: 'Bericht in kanaal Algemeen · Rijk',
      });
    });

    it('names the person a direct message is written to', () => {
      history.channel.value = { ...CHANNEL, channel_type: 'D', display_name: 'Noor Bakker', team_display_name: null };
      const composer = mountView().findComponent({ name: 'ReplyComposer' });
      expect(composer.props('target').accessibleLabel).toBe('Bericht aan Noor Bakker');
    });

    // The sent message arrives in the list above. A composer still showing it
    // would say it twice.
    it('starts the composer over once a message is sent', async () => {
      const wrapper = mountView();
      const before = wrapper.findComponent({ name: 'ReplyComposer' }).attributes('data-instance');

      wrapper.findComponent({ name: 'ReplyComposer' }).vm.$emit('sent');
      await wrapper.vm.$nextTick();

      const after = wrapper.findComponent({ name: 'ReplyComposer' }).attributes('data-instance');
      expect(after).not.toBe(before);
    });

    it('hands the new composer focus when the writer was still in the old one', async () => {
      const wrapper = mountView({ attachTo: document.body });
      const before = wrapper.findComponent({ name: 'ReplyComposer' });
      (before.find('[data-testid="field"]').element as HTMLElement).focus();

      before.vm.$emit('sent');
      await wrapper.vm.$nextTick();
      await wrapper.vm.$nextTick();

      const after = wrapper.findComponent({ name: 'ReplyComposer' }).attributes('data-instance');
      expect(focused).toEqual([Number(after)]);
      wrapper.unmount();
    });

    it('leaves focus where it is when the writer has moved on', async () => {
      const elsewhere = document.createElement('button');
      document.body.append(elsewhere);
      const wrapper = mountView({ attachTo: document.body });
      elsewhere.focus();

      wrapper.findComponent({ name: 'ReplyComposer' }).vm.$emit('sent');
      await wrapper.vm.$nextTick();
      await wrapper.vm.$nextTick();

      expect(focused).toEqual([]);
      expect(document.activeElement).toBe(elsewhere);
      wrapper.unmount();
      elsewhere.remove();
    });

    // The field simply goes empty, which reads the same as a lost message.
    it('says where a scheduled message went', () => {
      const wrapper = mountView();
      wrapper.findComponent({ name: 'ReplyComposer' }).vm.$emit('scheduled');

      expect(useNotificationList().value).toMatchObject([
        { message: 'Bericht ingepland. Je vindt het onder Uitgaande post.', variant: 'success' },
      ]);
    });

    describe('opened again while its own message is still going out', () => {
      beforeEach(() => {
        vi.useFakeTimers();
      });

      // The text is in the local copy until the request settles: a composer
      // would offer it as unsent, and keep it after it had gone out.
      it('waits for that send instead of offering its text again', async () => {
        let finish: () => void = () => {};
        startSend(() => new Promise<void>((resolve) => (finish = resolve)));
        const wrapper = mountView();

        expect(wrapper.findComponent({ name: 'ReplyComposer' }).exists()).toBe(false);
        expect(wrapper.find('[data-testid="channel-sending"]').attributes('text')).toBe(
          'Bericht verzenden...',
        );

        // The undo window has passed and the request is on its way.
        await vi.advanceTimersByTimeAsync(SEND_UNDO_WINDOW_MS);
        expect(wrapper.findComponent({ name: 'ReplyComposer' }).exists()).toBe(false);

        finish();
        await vi.advanceTimersByTimeAsync(0);
        expect(wrapper.find('[data-testid="channel-sending"]').exists()).toBe(false);
        expect(wrapper.findComponent({ name: 'ReplyComposer' }).exists()).toBe(true);
      });

      it('gives the composer back when the send is undone', async () => {
        startSend();
        const wrapper = mountView();
        expect(wrapper.findComponent({ name: 'ReplyComposer' }).exists()).toBe(false);

        cancelDelayedSend('channel:a1:c1');
        await wrapper.vm.$nextTick();
        expect(wrapper.findComponent({ name: 'ReplyComposer' }).exists()).toBe(true);
      });

      it('is not held back by a send in another channel', () => {
        scheduleDelayedSend({
          key: 'channel:a1:c2',
          message: 'Bericht verzonden',
          fire: () => Promise.resolve(),
          onCancel: () => {},
          onError: () => {},
        });
        expect(mountView().findComponent({ name: 'ReplyComposer' }).exists()).toBe(true);
      });

      // Its own composer shows the send itself. Taking it away would also
      // take the place a failure is reported in.
      it('keeps the composer that is sending', async () => {
        const wrapper = mountView();
        startSend();
        await wrapper.vm.$nextTick();

        expect(wrapper.findComponent({ name: 'ReplyComposer' }).exists()).toBe(true);
        expect(wrapper.find('[data-testid="channel-sending"]').exists()).toBe(false);
      });
    });

    describe('archived', () => {
      beforeEach(() => {
        history.channel.value = { ...CHANNEL, archived: true };
      });

      it('says so under its name and where a message would be written', () => {
        const wrapper = mountView();
        expect(supportingText(wrapper)).toBe('Rijk, gearchiveerd');
        expect(wrapper.find('[data-testid="channel-compose"]').exists()).toBe(false);

        const note = wrapper.find('[data-testid="channel-archived"]');
        expect(note.element.tagName).toBe('NLDD-INLINE-DIALOG');
        expect(note.attributes('text')).toBe('Dit kanaal is gearchiveerd');
        expect(note.attributes('supporting-text')).toBe(
          'Je kunt het lezen. Schrijven en reageren kan hier niet meer.',
        );
        expect(wrapper.findComponent({ name: 'ChannelMessages' }).props('channel').archived).toBe(true);
      });

      it('says so in a window into its history too, next to the way to its newest messages', () => {
        history.hasLater.value = true;
        const wrapper = mountView({ anchorId: 'p1' });
        expect(wrapper.find('[data-testid="channel-to-latest"]').exists()).toBe(true);
        expect(wrapper.find('[data-testid="channel-archived"]').exists()).toBe(true);
        expect(wrapper.find('[data-testid="channel-compose"]').exists()).toBe(false);
      });

      it('can still be searched', () => {
        expect(mountView().find('[data-testid="channel-search"]').exists()).toBe(true);
      });
    });

    it('has no such note for a channel that is open', () => {
      const wrapper = mountView();
      expect(wrapper.find('[data-testid="channel-archived"]').exists()).toBe(false);
      expect(wrapper.find('[data-testid="channel-compose"]').exists()).toBe(true);
    });

    // A server that will not describe an archived channel gives it no name,
    // and Mattermost would refuse the message.
    it('takes no message in a channel Mattermost no longer describes', () => {
      history.channel.value = { ...CHANNEL, display_name: '', team_id: null, team_display_name: null };
      const wrapper = mountView();
      expect(wrapper.find('[data-testid="channel-compose"]').exists()).toBe(false);
      expect(wrapper.find('h1').text()).toBe('Kanaal');
      expect(supportingText(wrapper)).toBeUndefined();
    });

    it('says the messages are from before when a refresh failed', () => {
      const wrapper = mountView();
      expect(wrapper.find('nldd-banner').exists()).toBe(false);

      history.isStale.value = true;
      const stale = mountView().find('nldd-banner');
      expect(stale.attributes('variant')).toBe('warning');
      expect(stale.attributes('text')).toBe('Verversen is mislukt. Je ziet de berichten van eerder.');
    });
  });

  describe('opened at a message', () => {
    const ANCHOR = 'reply0000000000000000000a1';
    const ROOT = 'root00000000000000000000a1';
    const toLatest = (wrapper: ReturnType<typeof mountView>) =>
      wrapper.find('[data-testid="channel-to-latest"]');

    beforeEach(() => {
      history.channel.value = CHANNEL;
      history.anchorPostId.value = ROOT;
      history.hasLater.value = true;
    });

    it('asks for the channel around that message', () => {
      mountView({ anchorId: ANCHOR });
      expect(useChannelHistory).toHaveBeenCalledWith('a1', 'c1', ANCHOR);
    });

    it('hands the messages the message asked for and the one it was found under', () => {
      history.isLoadingLater.value = true;
      history.laterFailed.value = true;
      const messages = mountView({ anchorId: ANCHOR }).findComponent({ name: 'ChannelMessages' });

      expect(messages.props()).toMatchObject({
        anchorId: ANCHOR,
        anchorRootId: ROOT,
        hasLater: true,
        loadingLater: true,
        laterFailed: true,
      });
    });

    it('pages forward on request', () => {
      const wrapper = mountView({ anchorId: ANCHOR });
      wrapper.findComponent({ name: 'ChannelMessages' }).vm.$emit('loadLater');
      expect(history.loadLater).toHaveBeenCalledTimes(1);
      expect(history.loadEarlier).not.toHaveBeenCalled();
    });

    // A message sent from here would land at the end of the channel, which a
    // window into its history does not show.
    it('takes no message while the channel goes on after what is shown', () => {
      const wrapper = mountView({ anchorId: ANCHOR });
      expect(wrapper.findComponent({ name: 'ReplyComposer' }).exists()).toBe(false);
      expect(wrapper.find('[data-testid="channel-compose"]').exists()).toBe(false);
    });

    it('links to the same channel at its newest messages, without the message', () => {
      const link = toLatest(mountView({ anchorId: ANCHOR }));
      expect(link.attributes('text')).toBe('Naar de nieuwste berichten');
      expect(link.attributes('href')).toBe('/kanalen/a1/c1');
    });

    it('goes there in place on a plain click', async () => {
      const wrapper = mountView({ anchorId: ANCHOR });
      const click = new MouseEvent('click', { bubbles: true, cancelable: true });
      toLatest(wrapper).element.dispatchEvent(click);

      expect(click.defaultPrevented).toBe(true);
      expect(push).toHaveBeenCalledWith({
        name: 'channel',
        params: { accountId: 'a1', channelId: 'c1' },
      });
    });

    it.each([
      ['with Cmd', { metaKey: true }],
      ['with Ctrl', { ctrlKey: true }],
      ['with Shift', { shiftKey: true }],
      ['with Alt', { altKey: true }],
      ['of the middle button', { button: 1 }],
    ])('leaves a click %s to the browser, so a new tab works', (_label, init) => {
      const wrapper = mountView({ anchorId: ANCHOR });
      const click = new MouseEvent('click', { bubbles: true, cancelable: true, ...init });
      toLatest(wrapper).element.dispatchEvent(click);

      expect(click.defaultPrevented).toBe(false);
      expect(push).not.toHaveBeenCalled();
    });

    it('does not offer a send from before as going out here', () => {
      vi.useFakeTimers();
      startSend(() => new Promise<void>(() => {}));
      const wrapper = mountView({ anchorId: ANCHOR });
      expect(wrapper.find('[data-testid="channel-sending"]').exists()).toBe(false);
      expect(toLatest(wrapper).exists()).toBe(true);
    });

    it('becomes the channel page once nothing later is left', async () => {
      const wrapper = mountView({ anchorId: ANCHOR });
      history.hasLater.value = false;
      await wrapper.vm.$nextTick();

      expect(toLatest(wrapper).exists()).toBe(false);
      expect(wrapper.findComponent({ name: 'ReplyComposer' }).props('target')).toMatchObject({
        key: 'channel:a1:c1',
      });
      expect(wrapper.findComponent({ name: 'ChannelMessages' }).props('hasLater')).toBe(false);
    });

    it('has neither link nor window when the message is a recent one', () => {
      history.hasLater.value = false;
      const wrapper = mountView({ anchorId: ANCHOR });
      expect(toLatest(wrapper).exists()).toBe(false);
      expect(wrapper.findComponent({ name: 'ReplyComposer' }).exists()).toBe(true);
    });
  });

  describe('when nothing loads', () => {
    it.each([404, 422])('says the channel is not there on a %i, and points at the others', async (status) => {
      history.error.value = new ApiError(status, null, 'nee');
      const wrapper = mountView();
      const banner = wrapper.find('nldd-banner');

      expect(banner.attributes('variant')).toBe('critical');
      expect(banner.attributes('text')).toBe('Dit kanaal of gesprek is niet gevonden.');
      expect(banner.attributes('supporting-text')).toBe('Het bestaat niet meer, of je bent er geen lid van.');
      expect(wrapper.find('[data-testid="channel-retry"]').exists()).toBe(false);
      expect(wrapper.find('[data-testid="messages"]').exists()).toBe(false);

      historyEntry.back = '/kanalen';
      await wrapper.find('[data-testid="channel-other"]').trigger('click');
      expect(back).toHaveBeenCalledTimes(1);
    });

    it('points at the broken link to Mattermost, which is fixed elsewhere', () => {
      history.error.value = new ApiError(401, null, 'verlopen');
      const wrapper = mountView();
      expect(wrapper.find('nldd-banner').attributes('text')).toBe(
        'Berichten kunnen niet worden geladen tot de Mattermost-koppeling is hersteld.',
      );
      expect(wrapper.findAll('nldd-banner nldd-button')).toHaveLength(0);
    });

    // Once the sync has marked the token expired, the server answers 404 for
    // the whole account: that is still the link, not the channel.
    it.each(['expired', 'error'] as const)('reads a 404 on an account that is %s as the link too', (status) => {
      accounts.value = [{ ...account('a1', 'Rijksoverheid'), status }];
      history.error.value = new ApiError(404, null, 'mattermost not linked');
      const wrapper = mountView();
      expect(wrapper.find('nldd-banner').attributes('text')).toBe(
        'Berichten kunnen niet worden geladen tot de Mattermost-koppeling is hersteld.',
      );
      expect(wrapper.find('[data-testid="channel-other"]').exists()).toBe(false);
    });

    it('calls a channel on an account that is not yours not found', () => {
      accounts.value = [account('a2', 'Community')];
      history.error.value = new ApiError(404, null, 'mattermost not linked');
      expect(mountView().find('nldd-banner').attributes('text')).toBe(
        'Dit kanaal of gesprek is niet gevonden.',
      );
    });

    describe('at a message that is gone', () => {
      const ANCHOR = 'weg00000000000000000000001';
      const gone = () => new ApiError(404, { detail: 'message not found' }, 'message not found');

      it('says the message is not there, and shows the channel instead on request', async () => {
        history.error.value = gone();
        const wrapper = mountView({ anchorId: ANCHOR });
        const banner = wrapper.find('nldd-banner');

        expect(banner.attributes('variant')).toBe('critical');
        expect(banner.attributes('text')).toBe('Dit bericht is niet gevonden.');
        expect(banner.attributes('supporting-text')).toBe(
          'Het is verwijderd, of het staat niet in dit kanaal.',
        );
        expect(wrapper.find('[data-testid="channel-other"]').exists()).toBe(false);
        expect(wrapper.find('[data-testid="channel-retry"]').exists()).toBe(false);
        expect(wrapper.find('[data-testid="messages"]').exists()).toBe(false);

        const show = wrapper.find('[data-testid="channel-latest"]');
        expect(show.attributes('text')).toBe('Toon het kanaal');
        await show.trigger('click');
        // Replaced, not pushed: "back" should not land on the dead address.
        expect(replace).toHaveBeenCalledWith({
          name: 'channel',
          params: { accountId: 'a1', channelId: 'c1' },
        });
        expect(push).not.toHaveBeenCalled();
      });

      it.each([
        ['the channel itself is not there', { detail: 'channel not found' }],
        ['the answer names no reason', null],
        ['the answer is not JSON', '<html>Not Found</html>'],
        ['the reason is a validation list', { detail: [{ loc: ['query'], msg: 'message not found' }] }],
      ])('still reads a 404 as the channel when %s', (_label, body) => {
        history.error.value = new ApiError(404, body, 'nee');
        const wrapper = mountView({ anchorId: ANCHOR });
        expect(wrapper.find('nldd-banner').attributes('text')).toBe(
          'Dit kanaal of gesprek is niet gevonden.',
        );
        expect(wrapper.find('[data-testid="channel-latest"]').exists()).toBe(false);
      });

      it('does not take another status with the same words for it', () => {
        history.error.value = new ApiError(502, { detail: 'message not found' }, 'down');
        const wrapper = mountView({ anchorId: ANCHOR });
        expect(wrapper.find('nldd-banner').attributes('text')).toBe('Mattermost is niet bereikbaar.');
      });

      // The link is what is broken then, and the message may well be there.
      it('points at the Mattermost link first when the account is not linked any more', () => {
        accounts.value = [{ ...account('a1', 'Rijksoverheid'), status: 'expired' }];
        history.error.value = gone();
        const wrapper = mountView({ anchorId: ANCHOR });
        expect(wrapper.find('nldd-banner').attributes('text')).toBe(
          'Berichten kunnen niet worden geladen tot de Mattermost-koppeling is hersteld.',
        );
        expect(wrapper.find('[data-testid="channel-latest"]').exists()).toBe(false);
      });
    });

    it('asks for patience when Mattermost rate-limits', () => {
      history.error.value = new ApiError(429, null, 'te veel');
      const wrapper = mountView();
      expect(wrapper.find('nldd-banner').attributes('text')).toBe(
        'Mattermost limiteert onze aanvragen. Probeer het over een paar minuten opnieuw.',
      );
      expect(wrapper.find('[data-testid="channel-retry"]').exists()).toBe(true);
    });

    it('offers another try when Mattermost cannot be reached', async () => {
      history.error.value = new ApiError(502, null, 'down');
      const wrapper = mountView();
      expect(wrapper.find('nldd-banner').attributes('text')).toBe('Mattermost is niet bereikbaar.');
      expect(wrapper.find('[data-testid="channel-other"]').exists()).toBe(false);

      const retry = wrapper.find('[data-testid="channel-retry"]');
      expect(retry.attributes('loading')).toBeUndefined();
      await retry.trigger('click');
      expect(history.refetch).toHaveBeenCalledTimes(1);

      history.isFetching.value = true;
      await wrapper.vm.$nextTick();
      expect(wrapper.find('[data-testid="channel-retry"]').attributes('loading')).toBe('true');
    });
  });
});
