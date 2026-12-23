import { VueQueryPlugin } from '@tanstack/vue-query';
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h } from 'vue';

import type { MergedHit } from '../../lib/searchMerge';
import type { ChannelHeader, ThreadMessage } from '../../types/api';

const { push, toggleReaction } = vi.hoisted(() => ({ push: vi.fn(), toggleReaction: vi.fn() }));

vi.mock('vue-router', async () => {
  const actual = await vi.importActual<typeof import('vue-router')>('vue-router');
  return {
    ...actual,
    useRouter: () => ({
      push,
      resolve: ({
        params,
        query,
      }: {
        params: { accountId: string; channelId: string };
        query: { bericht: string };
      }) => ({
        href: `/kanalen/${params.accountId}/${params.channelId}?bericht=${query.bericht}`,
      }),
    }),
  };
});

// The real one brings the reaction bar and its mutations. What a hit adds is
// what it hands over and what it puts in the actions slot.
vi.mock('../cards/MessageItem.vue', () => ({
  default: defineComponent({
    name: 'MessageItem',
    props: {
      msg: { type: Object, required: true },
      target: { type: Object, required: true },
      accountId: { type: String, default: null },
      mentions: { type: Object, required: true },
      currentUser: { type: Object, default: null },
      hideAddReaction: Boolean,
      readOnly: Boolean,
      relativeTime: Boolean,
    },
    emits: ['openImages', 'focusAddReaction', 'reactionsChange'],
    setup(_props, { slots, expose }) {
      expose({ toggleReaction });
      return () => h('li', { 'data-testid': 'message-item' }, slots.actions?.());
    },
  }),
}));

vi.mock('../postvak/MessagePromoteMenu.vue', () => ({
  default: defineComponent({
    name: 'MessagePromoteMenu',
    props: {
      accountId: { type: String, required: true },
      channelId: { type: String, required: true },
      postId: { type: String, required: true },
      permalink: { type: String, default: null },
    },
    emits: ['toggle', 'promoted'],
    setup: () => () => h('div', { 'data-testid': 'promote-menu' }),
  }),
}));

vi.mock('../../api/search', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api/search')>()),
  searchAccount: vi.fn(),
}));

vi.mock('../composer/EmojiPicker.vue', () => ({
  default: defineComponent({
    name: 'EmojiPicker',
    emits: ['select', 'close'],
    setup: (_p, { emit }) => () =>
      h('button', { 'data-testid': 'pick-plus-one', onClick: () => emit('select', { name: '+1' }) }, '+1'),
  }),
}));

import { searchAccount } from '../../api/search';
import { resetSearchSession, useSearchSession } from '../../stores/searchSession';
import SearchHit from './SearchHit.vue';

function message(overrides: Partial<ThreadMessage> = {}): ThreadMessage {
  return {
    post_id: 'p1',
    root_id: '',
    is_root: true,
    reply_count: 0,
    author_id: 'u-noor',
    author_username: 'noor',
    author_display_name: 'Noor Bakker',
    author_avatar_version: 0,
    message: 'De notaris belt morgen terug.',
    posted_at: '2026-03-04T09:15:00Z',
    is_saved: false,
    attachments: [],
    reactions: [],
    ...overrides,
  };
}

function channel(overrides: Partial<ChannelHeader> = {}): ChannelHeader {
  return {
    channel_id: 'ch1',
    channel_type: 'O',
    display_name: 'Algemeen',
    participant_ids: [],
    team_id: 't1',
    team_name: 'digitale-overheid',
    team_display_name: 'Digitale Overheid',
    archived: false,
    ...overrides,
  };
}

function hit(overrides: Partial<MergedHit> = {}): MergedHit {
  return {
    accountId: 'a1',
    accountLabel: 'Rijksoverheid',
    channelId: 'ch1',
    channel: channel(),
    message: message(),
    card: null,
    exact: true,
    ...overrides,
  };
}

const ME = { user_id: 'u-me', username: 'sam', display_name: 'Sam de Vries', avatar_version: 0, mine: true };

function mountHit(overrides: Partial<MergedHit> = {}, props: Record<string, unknown> = {}) {
  return mount(SearchHit, {
    props: {
      hit: hit(overrides),
      currentUser: ME,
      showServer: false,
      permalink: 'https://mm.example/digitale-overheid/pl/p1',
      ...props,
    },
  });
}

function tags(wrapper: ReturnType<typeof mountHit>): (string | undefined)[] {
  return wrapper.findAll('nldd-tag').map((t) => t.attributes('text'));
}

function whereText(wrapper: ReturnType<typeof mountHit>): string {
  return wrapper.findAll('[data-testid="search-hit"] > nldd-container > span').map((s) => s.text()).join(' | ');
}

describe('SearchHit', () => {
  beforeEach(() => vi.clearAllMocks());

  describe('the line saying where the message is', () => {
    it('names the channel and its team', () => {
      const wrapper = mountHit();
      expect(whereText(wrapper)).toBe('Algemeen | Digitale Overheid');
      expect(wrapper.find('nldd-icon').attributes('icon')).toBe('message-rectangle-text');
      // Beside text an icon needs a pixel size, or it fills its parent.
      expect(wrapper.find('nldd-icon').attributes('size')).toBe('16');
    });

    it('names the server only when more than one is connected', () => {
      expect(whereText(mountHit({}, { showServer: true }))).toBe(
        'Algemeen | Digitale Overheid, Rijksoverheid',
      );
    });

    it('calls a direct conversation and a group what they are', () => {
      const direct = mountHit({
        channel: channel({ channel_type: 'D', display_name: 'Noor Bakker', team_id: null, team_display_name: null }),
      });
      expect(whereText(direct)).toBe('Noor Bakker | Direct bericht');
      expect(direct.find('nldd-icon').attributes('icon')).toBe('person');

      const group = mountHit(
        { channel: channel({ channel_type: 'G', display_name: 'Noor, Sam', team_id: null, team_display_name: null }) },
        { showServer: true },
      );
      expect(whereText(group)).toBe('Noor, Sam | Groepsgesprek, Rijksoverheid');
      expect(group.find('nldd-icon').attributes('icon')).toBe('person-2');
    });

    it('still says something when Mattermost would not name the channel', () => {
      expect(whereText(mountHit({ channel: null }))).toBe('Kanaal');
      expect(whereText(mountHit({ channel: null }, { showServer: true }))).toBe('Kanaal | Rijksoverheid');
      expect(whereText(mountHit({ channel: channel({ display_name: '  ' }) }))).toBe(
        'Kanaal | Digitale Overheid',
      );
      expect(
        whereText(mountHit({ channel: channel({ channel_type: 'D', display_name: '', team_display_name: null }) })),
      ).toBe('Gesprek | Direct bericht');
    });

    it('shows a name with non-ASCII, quotes and markup as text', () => {
      const wrapper = mountHit({
        channel: channel({ display_name: 'Één "team" <b>🙂</b>', team_display_name: 'd\'Angelo & co' }),
      });
      expect(whereText(wrapper)).toBe('Één "team" <b>🙂</b> | d\'Angelo & co');
      expect(wrapper.find('[data-testid="search-hit"] > div b').exists()).toBe(false);
    });
  });

  describe('tags', () => {
    it('has none for a plain message', () => {
      expect(tags(mountHit())).toEqual([]);
    });

    it('marks a reply', () => {
      expect(tags(mountHit({ message: message({ root_id: 'root-1' }) }))).toEqual(['Antwoord in een draadje']);
    });

    it.each([
      [{ id: 'c1', track: 'todo', completed: false }, 'Op je takenlijst', 'clipboard'],
      [{ id: 'c1', track: 'reading_list', completed: false }, 'Op je leeslijst', 'book'],
      [{ id: 'c1', track: 'todo', completed: true }, 'Afgerond', 'file-box'],
      [{ id: 'c1', track: 'reading_list', completed: true }, 'Afgerond', 'file-box'],
    ] as const)('says what list the message is on: %j', (card, text, icon) => {
      const wrapper = mountHit({ card });
      expect(tags(wrapper)).toEqual([text]);
      expect(wrapper.find('nldd-tag').attributes('icon')).toBe(icon);
    });

    it('says the channel is archived, before the rest', () => {
      const wrapper = mountHit({
        channel: channel({ archived: true }),
        message: message({ root_id: 'root-1' }),
      });
      expect(tags(wrapper)).toEqual(['Gearchiveerd', 'Antwoord in een draadje']);
    });

    it('shows both for a reply that is on a list', () => {
      const wrapper = mountHit({
        message: message({ root_id: 'root-1' }),
        card: { id: 'c1', track: 'todo', completed: false },
      });
      expect(tags(wrapper)).toEqual(['Antwoord in een draadje', 'Op je takenlijst']);
    });
  });

  describe('the message', () => {
    it('hands the message over with an absolute date and reactions on its own server', () => {
      const wrapper = mountHit({ accountId: 'a2', channelId: 'ch9' });
      const item = wrapper.findComponent({ name: 'MessageItem' });

      expect(item.props('msg')).toMatchObject({ post_id: 'p1' });
      expect(item.props('accountId')).toBe('a2');
      expect(item.props('relativeTime')).toBe(false);
      expect(item.props('hideAddReaction')).toBe(true);
      expect(item.props('mentions')).toEqual({});
      expect(item.props('currentUser')).toEqual(ME);
      expect(item.props('target')).toMatchObject({ accountId: 'a2' });
    });

    it('passes image attachments on to the lightbox of the page', () => {
      const wrapper = mountHit();
      const images = [{ src: '/api/mm/file/f1?account_id=a1', alt: 'foto.png' }];
      wrapper.findComponent({ name: 'MessageItem' }).vm.$emit('openImages', images, 0);

      expect(wrapper.emitted('openImages')).toEqual([[images, 0]]);
    });

    it('writes a reaction picked in the bar through the message itself', async () => {
      const wrapper = mountHit();
      await wrapper.find('[data-testid="message-action-react"]').trigger('click');
      await wrapper.find('[data-testid="pick-plus-one"]').trigger('click');

      expect(toggleReaction).toHaveBeenCalledWith('+1');
    });
  });

  // Mattermost refuses a reaction there. The hit still leads to its channel.
  describe('in an archived channel', () => {
    it('takes no reaction and still opens', () => {
      const wrapper = mountHit({ channel: channel({ archived: true }) });
      expect(wrapper.find('[data-testid="message-action-react"]').exists()).toBe(false);
      expect(wrapper.findComponent({ name: 'MessageItem' }).props('readOnly')).toBe(true);
      expect(wrapper.find('[data-testid="search-hit-open"]').exists()).toBe(true);
      expect(wrapper.find('[data-testid="message-action-more"]').exists()).toBe(true);
    });

    it('is not how a hit in an open channel reads, or one Mattermost would not describe', () => {
      for (const where of [channel(), null]) {
        const wrapper = mountHit({ channel: where });
        expect(wrapper.find('[data-testid="message-action-react"]').exists()).toBe(true);
        expect(wrapper.findComponent({ name: 'MessageItem' }).props('readOnly')).toBe(false);
      }
    });
  });

  describe('actions', () => {
    it('offers no reply: a hit has no composer', () => {
      const wrapper = mountHit();
      expect(wrapper.find('[data-testid="message-action-reply"]').exists()).toBe(false);
      expect(wrapper.find('[data-testid="message-action-react"]').exists()).toBe(true);
    });

    it('links to the channel at the message, as a real link', () => {
      const wrapper = mountHit({ accountId: 'a2', channelId: 'ch9', message: message({ post_id: 'p77' }) });
      const open = wrapper.find('[data-testid="search-hit-open"]');

      expect(open.attributes('text')).toBe('Toon in kanaal');
      expect(open.attributes('href')).toBe('/kanalen/a2/ch9?bericht=p77');
      // The visible words first, then which message: a list of hits is a list of these.
      expect(open.attributes('accessible-label')).toMatch(/^Toon in kanaal, bericht van Noor Bakker, /);
    });

    // A search mostly finds old messages, where "19 maanden geleden" fits a
    // whole month of them.
    it('names two old hits from one person apart, to the minute', () => {
      const labels = ['2025-02-05T16:48:00Z', '2025-02-05T18:48:00Z'].map((posted_at) =>
        mountHit({ message: message({ posted_at }) })
          .find('[data-testid="search-hit-open"]')
          .attributes('accessible-label'),
      );
      expect(labels[0]).not.toBe(labels[1]);
      const when = new Date('2025-02-05T16:48:00Z').toLocaleString('nl-NL', {
        dateStyle: 'medium',
        timeStyle: 'short',
      });
      expect(labels[0]).toBe(`Toon in kanaal, bericht van Noor Bakker, ${when}`);
    });

    it.each(['D', 'G'] as const)('says "gesprek" for a %s conversation', (type) => {
      const wrapper = mountHit({ channel: channel({ channel_type: type, team_display_name: null }) });
      expect(wrapper.find('[data-testid="search-hit-open"]').attributes('text')).toBe('Toon in gesprek');
    });

    it('opens the channel in the app on a plain click', () => {
      const wrapper = mountHit();
      const click = new MouseEvent('click', { bubbles: true, cancelable: true });
      wrapper.find('[data-testid="search-hit-open"]').element.dispatchEvent(click);

      expect(click.defaultPrevented).toBe(true);
      expect(push).toHaveBeenCalledWith({
        name: 'channel',
        params: { accountId: 'a1', channelId: 'ch1' },
        query: { bericht: 'p1' },
      });
    });

    it.each(['metaKey', 'ctrlKey', 'shiftKey', 'altKey'] as const)(
      'leaves a %s click to the link, so a new tab works',
      (modifier) => {
        const wrapper = mountHit();
        const click = new MouseEvent('click', { bubbles: true, cancelable: true, [modifier]: true });
        wrapper.find('[data-testid="search-hit-open"]').element.dispatchEvent(click);

        expect(click.defaultPrevented).toBe(false);
        expect(push).not.toHaveBeenCalled();
      },
    );

    it('offers the list menu with the Mattermost link of this message', () => {
      const wrapper = mountHit({ accountId: 'a2', channelId: 'ch9', message: message({ post_id: 'p77' }) });
      const more = wrapper.find('[data-testid="message-action-more"]');
      const menu = wrapper.findComponent({ name: 'MessagePromoteMenu' });

      expect(more.attributes('popup-type')).toBe('menu');
      expect(more.attributes('accessible-label')).toMatch(/^Meer acties voor het bericht van Noor Bakker, /);
      expect(menu.attributes('slot')).toBe('popup');
      expect(menu.props()).toEqual({
        accountId: 'a2',
        channelId: 'ch9',
        postId: 'p77',
        permalink: 'https://mm.example/digitale-overheid/pl/p1',
      });
    });

    it('passes on that there is no Mattermost link', () => {
      const wrapper = mountHit({}, { permalink: null });
      expect(wrapper.findComponent({ name: 'MessagePromoteMenu' }).props('permalink')).toBeNull();
    });

    it('keeps the bar up while its menu is open', async () => {
      const wrapper = mountHit();
      const bar = () => wrapper.find('.wg-message-actions');
      expect(bar().attributes('data-open')).toBeUndefined();

      const menu = wrapper.findComponent({ name: 'MessagePromoteMenu' });
      menu.vm.$emit('toggle', { newState: 'open' });
      await wrapper.vm.$nextTick();
      expect(bar().attributes('data-open')).toBeDefined();

      menu.vm.$emit('toggle', { newState: 'closed' });
      await wrapper.vm.$nextTick();
      expect(bar().attributes('data-open')).toBeUndefined();
    });

    it('names the author by username, or says it is unknown', () => {
      const byUsername = mountHit({ message: message({ author_display_name: '' }) });
      expect(byUsername.find('[data-testid="search-hit-open"]').attributes('accessible-label')).toMatch(
        /bericht van noor, /,
      );

      const unknown = mountHit({ message: message({ author_display_name: '', author_username: '' }) });
      expect(unknown.find('[data-testid="search-hit-open"]').attributes('accessible-label')).toMatch(
        /bericht van onbekend, /,
      );
    });
  });

  // With the real message, reaction bar and menu: what they hand out has to
  // arrive in the held result, or "Terug" shows the hit as it was found.
  describe("the reader's own action on a held hit", () => {
    const session = useSearchSession();
    let wrapper: ReturnType<typeof mountHit> | null = null;
    let respond: (url: string) => { status: number; body?: unknown };

    async function mountHeld() {
      const { default: MessageItem } =
        await vi.importActual<typeof import('../cards/MessageItem.vue')>('../cards/MessageItem.vue');
      const { default: MessagePromoteMenu } =
        await vi.importActual<typeof import('../postvak/MessagePromoteMenu.vue')>('../postvak/MessagePromoteMenu.vue');
      wrapper = mount(SearchHit, {
        props: { hit: session.hits.value[0], currentUser: ME, showServer: false, permalink: null },
        global: { plugins: [VueQueryPlugin], stubs: { MessageItem, MessagePromoteMenu } },
      }) as ReturnType<typeof mountHit>;
      return wrapper;
    }

    const badges = () => wrapper!.findAll('[data-emoji]').map((b) => [b.attributes('aria-label'), b.attributes('aria-pressed')]);

    async function pickPlusOne() {
      await wrapper!.find('[data-testid="message-action-react"]').trigger('click');
      await wrapper!.find('[data-testid="pick-plus-one"]').trigger('click');
    }

    async function comeBack() {
      wrapper!.unmount();
      await mountHeld();
    }

    beforeEach(async () => {
      resetSearchSession();
      respond = () => ({ status: 200, body: {} });
      vi.stubGlobal('fetch', vi.fn(async (url: string) => {
        const { status, body } = respond(String(url));
        return new Response(status === 204 ? null : JSON.stringify(body), {
          status,
          headers: { 'Content-Type': 'application/json' },
        });
      }));
      vi.mocked(searchAccount).mockResolvedValue({
        hits: [{ channel_id: 'ch1', card: null, message: message(), exact: true }],
        channels: { ch1: channel() },
        older_cursor: null,
        search_unavailable: false,
        skipped_rest_of_day: false,
        also_found: [],
        current_user: ME,
      });
      session.terms.value = 'notaris';
      await session.search([{ id: 'a1', label: 'Rijksoverheid' }]);
      await mountHeld();
    });

    afterEach(() => {
      wrapper?.unmount();
      wrapper = null;
      resetSearchSession();
      vi.unstubAllGlobals();
    });

    it('still shows a reaction after coming back, and takes it away on the next press', async () => {
      await pickPlusOne();
      await flushPromises();
      expect(badges()).toEqual([['+1 1', 'true']]);

      await comeBack();
      expect(badges()).toEqual([['+1 1', 'true']]);

      vi.mocked(fetch).mockClear();
      respond = () => ({ status: 204 });
      await pickPlusOne();
      await flushPromises();
      expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'DELETE')).toHaveLength(1);
      await comeBack();
      expect(badges()).toEqual([]);
    });

    it('does not keep a reaction Mattermost refused', async () => {
      respond = () => ({ status: 502, body: { detail: 'stuk' } });
      await pickPlusOne();
      await flushPromises();
      await vi.waitFor(() => expect(badges()).toEqual([]));
      await comeBack();
      expect(badges()).toEqual([]);
    });

    it('says what list the message is on once it is put there', async () => {
      respond = (url) =>
        url.includes('/api/cards/from-post')
          ? { status: 200, body: { created: true, card: { id: 'k1', track: 'reading_list', completed_at: null } } }
          : { status: 200, body: {} };
      const event = new CustomEvent('select');
      Object.defineProperty(event, 'target', {
        value: wrapper!.find('nldd-menu-item[value="reading-list"]').element,
      });
      wrapper!.find('nldd-menu').element.dispatchEvent(event);
      await flushPromises();
      await vi.waitFor(() =>
        expect(session.hits.value[0].card).toEqual({ id: 'k1', track: 'reading_list', completed: false }),
      );
      await comeBack();
      expect(tags(wrapper!)).toEqual(['Op je leeslijst']);
    });
  });
});
