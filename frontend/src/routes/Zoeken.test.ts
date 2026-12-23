import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h, nextTick, ref, type Ref } from 'vue';

import { ApiError } from '../api/client';
import type { AccountTarget, AllTargetsState } from '../api/mmCompose';
import type { Card, ChannelHeader, Draft, SearchHit as ApiSearchHit, SearchResponse } from '../types/api';

const { useAllTargets, useAccounts, useNotedCards, useDrafts, useScheduledPosts, push } = vi.hoisted(() => ({
  useAllTargets: vi.fn(),
  useAccounts: vi.fn(),
  useNotedCards: vi.fn(),
  useDrafts: vi.fn(),
  useScheduledPosts: vi.fn(),
  push: vi.fn(),
}));

vi.mock('../components/PageShell.vue', () => ({
  default: { name: 'PageShell', template: '<div><slot /></div>' },
}));
vi.mock('../components/search/SearchFilters.vue', () => ({
  default: defineComponent({
    name: 'SearchFilters',
    props: { open: Boolean, filters: { type: Object, required: true } },
    emits: ['update:filters', 'close'],
    setup: () => () => h('div', { 'data-testid': 'filters-sheet' }),
  }),
}));
vi.mock('../components/search/SearchHit.vue', () => ({
  default: defineComponent({
    name: 'SearchHit',
    props: {
      hit: { type: Object, required: true },
      currentUser: { type: Object, default: null },
      showServer: Boolean,
      permalink: { type: String, default: null },
    },
    emits: ['openImages'],
    setup: (props) => () => h('li', { 'data-testid': 'hit', 'data-post': props.hit.message.post_id }),
  }),
}));
vi.mock('../components/cards/ImageLightbox.vue', () => ({
  default: defineComponent({
    name: 'ImageLightbox',
    props: { src: String, alt: String, position: Object, onPrev: Function, onNext: Function, onClose: Function },
    setup: (props) => () => h('div', { 'data-testid': 'lightbox', 'data-src': props.src }),
  }),
}));
vi.mock('../api/mmCompose', () => ({ useAllTargets }));
vi.mock('../api/hooks', () => ({ useAccounts, useNotedCards }));
vi.mock('../api/outgoingPosts', () => ({ useDrafts, useScheduledPosts }));
vi.mock('../api/search', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/search')>()),
  searchAccount: vi.fn(),
}));
vi.mock('vue-router', async () => {
  const actual = await vi.importActual<typeof import('vue-router')>('vue-router');
  return {
    ...actual,
    useRouter: () => ({
      push,
      resolve: ({ name, params }: { name: string; params?: { accountId: string; channelId: string } }) => ({
        href: params ? `/kanalen/${params.accountId}/${params.channelId}` : `/${name}`,
      }),
    }),
  };
});

import { searchAccount } from '../api/search';
import { EMPTY_FILTERS, type SearchFilters } from '../lib/searchFilters';
import { resetSearchOverlay, useSearchOverlay } from '../stores/searchOverlay';
import { resetSearchSession, useSearchSession } from '../stores/searchSession';
import Zoeken from './Zoeken.vue';

const ask = vi.mocked(searchAccount);
const session = useSearchSession();

const A = { id: 'a', label: 'Rijksoverheid' };
const B = { id: 'b', label: 'Gemeente' };

const at = (minute: number) =>
  new Date(Date.parse('2026-12-01T09:00:00Z') + minute * 60_000).toISOString();

function hit(id: string, minute: number, channelId = 'c1'): ApiSearchHit {
  return {
    channel_id: channelId,
    exact: true,
    card: null,
    message: {
      post_id: id,
      message: id,
      author_id: 'u1',
      author_username: 'sam',
      author_display_name: 'Sam',
      author_avatar_version: 0,
      posted_at: at(minute),
      is_root: true,
      root_id: '',
      is_saved: false,
      attachments: [],
      reactions: [],
      reply_count: 0,
    },
  };
}

const HEADER: ChannelHeader = {
  channel_id: 'c1',
  channel_type: 'O',
  display_name: 'Algemeen',
  participant_ids: [],
  team_id: 't1',
  team_name: 'digitale-overheid',
  team_display_name: 'Digitale Overheid',
};

function page(hits: ApiSearchHit[], more: Partial<SearchResponse> = {}): SearchResponse {
  return {
    hits,
    channels: { c1: HEADER },
    older_cursor: null,
    search_unavailable: false,
    skipped_rest_of_day: false,
    also_found: [],
    current_user: { user_id: 'me', username: 'ik', display_name: 'Ik', mine: true, avatar_version: 0 },
    ...more,
  };
}

function deferred() {
  let resolve!: (p: SearchResponse) => void;
  let reject!: (e: Error) => void;
  const promise = new Promise<SearchResponse>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Answers by account, in the order they are asked. */
function serve(answers: Record<string, (SearchResponse | Error | Promise<SearchResponse>)[]>): void {
  ask.mockImplementation(async (accountId) => {
    const next = answers[accountId]?.shift();
    if (!next) throw new Error(`unexpected request for ${accountId}`);
    if (next instanceof Error) throw next;
    return next;
  });
}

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
    accountId: 'a',
    accountLabel: 'Rijksoverheid',
    ...overrides,
  };
}

let targets: Ref<AllTargetsState>;

function mountPage(state: Partial<AllTargetsState> = {}) {
  targets = ref({
    items: [],
    accounts: [A, B],
    hasNoAccount: false,
    isLoading: false,
    isPartial: false,
    pendingAccountIds: [],
    isAllFailed: false,
    accountErrors: [],
    refetch: vi.fn(),
    ...state,
  });
  useAllTargets.mockReturnValue(targets);
  return mount(Zoeken, { attachTo: document.body });
}

type Page = ReturnType<typeof mountPage>;

// Dispatched on the field itself: it carries the listener.
async function emitOnField(wrapper: Page, type: 'input' | 'search', value: string) {
  wrapper.get('nldd-search-field').element.dispatchEvent(new CustomEvent(type, { detail: { value } }));
  await nextTick();
}

async function submit(wrapper: Page, value: string) {
  await emitOnField(wrapper, 'input', value);
  await emitOnField(wrapper, 'search', value);
  await flushPromises();
}

function press(el: Element, key: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  el.dispatchEvent(event);
  return event;
}

const PRESSES_LEFT_ALONE: [string, KeyboardEventInit][] = [
  ['with Shift', { shiftKey: true }],
  ['with Alt', { altKey: true }],
  ['with Ctrl', { ctrlKey: true }],
  ['with Cmd', { metaKey: true }],
  ['while composing', { isComposing: true }],
];

const shown = (wrapper: Page) => wrapper.findAll('[data-testid="hit"]').map((li) => li.attributes('data-post'));
const sheet = (wrapper: Page) => wrapper.findComponent({ name: 'SearchFilters' });
const banner = (wrapper: Page, id: string) => wrapper.find(`[data-testid="${id}"]`);
const count = (wrapper: Page) => wrapper.get('[data-testid="search-count"]').text();
const tokenTexts = (wrapper: Page) => wrapper.findAll('nldd-token').map((t) => t.attributes('text'));

function stubPointer(fine: boolean) {
  vi.spyOn(window, 'matchMedia').mockReturnValue({ matches: fine } as MediaQueryList);
}

const MINE: SearchFilters = { ...EMPTY_FILTERS, onlyMine: true };
const IN_CHANNEL_ON_A: SearchFilters = {
  ...EMPTY_FILTERS,
  channels: [{ accountId: 'a', channelId: 'c1', label: 'Algemeen' }],
};

/** What lives only in Waggle: notes on cards, and concepts. */
function own({ notes = [], drafts = [] }: { notes?: string[]; drafts?: string[] } = {}) {
  const updated_at = at(0);
  const list = (items: unknown[]) => ({ data: ref({ items }), isError: ref(false) });
  useNotedCards.mockReturnValue(list(notes.map((text, i) => (
    { id: `n${i}`, account_id: 'a', notes: text, updated_at, source_data: { channel_id: 'ch-1', channel_name: 'algemeen' } } as Card
  ))));
  useDrafts.mockReturnValue(list(drafts.map((content, i) => (
    { id: `d${i}`, card_id: null, content, updated_at, files: [] } as Draft
  ))));
  useScheduledPosts.mockReturnValue(list([]));
}

let wrapper: Page | null = null;

beforeEach(() => {
  vi.restoreAllMocks();
  ask.mockReset();
  push.mockReset();
  resetSearchSession();
  resetSearchOverlay();
  stubPointer(true);
  own();
  useAccounts.mockReturnValue({
    data: ref({
      accounts: [
        { id: 'a', label: 'Rijksoverheid', base_url: 'https://mm.rijk.example' },
        { id: 'b', label: 'Gemeente', base_url: 'https://mm.gemeente.example/api/v4' },
      ],
    }),
  });
});

afterEach(() => {
  wrapper?.unmount();
  wrapper = null;
});

describe('Zoeken: the page before a search', () => {
  it('shows the title, the field and what is searched', () => {
    wrapper = mountPage();

    expect(wrapper.get('h1').text()).toBe('Zoeken');

    const field = wrapper.get('nldd-search-field');
    expect(field.attributes('placeholder')).toBe('Zoek in je berichten');
    // It searches by itself, so there is no button to press.
    expect(field.attributes('search-button')).toBeUndefined();
    expect(field.attributes('maxlength')).toBe('200');

    const hint = wrapper.get('[data-testid="search-hint"]').text();
    expect(hint).toContain('alle kanalen en gesprekken waar je lid van bent');
    expect(hint).toMatch(
      /waar je lid van bent\. Je notities, concepten en niet verzonden berichten in Waggle doen ook mee\.\s+In Mattermost-berichten vind je ook andere vormen/,
    );
    expect(hint).toContain('"exacte zin"');
    expect(hint).toContain('-woord');
    expect(hint).toContain('begin*');
    expect(wrapper.find('[data-testid="search-results"]').exists()).toBe(false);
    expect(ask).not.toHaveBeenCalled();
  });

  it('says that the filters hold when there are any', () => {
    session.filters.value = IN_CHANNEL_ON_A;
    wrapper = mountPage();

    const hint = wrapper.get('[data-testid="search-hint"]').text();
    expect(hint).toMatch(/^Je zoekt binnen de filters hierboven\.\s+In Mattermost-berichten vind je ook andere vormen/);
    expect(hint).not.toContain('alle kanalen en gesprekken');
    expect(hint).not.toContain('Je notities');
    expect(hint).toContain('begin*');
  });

  it('promises no other word forms with "Zoek precies wat ik typ" on', () => {
    session.filters.value = { ...EMPTY_FILTERS, exactWords: true };
    wrapper = mountPage();

    const hint = wrapper.get('[data-testid="search-hint"]').text();
    expect(hint).toContain('Mattermost zoekt op hele woorden.');
    expect(hint).not.toContain('andere vormen');
  });

  it('leaves the page to the status banner when no Mattermost account is connected', () => {
    wrapper = mountPage({ accounts: [], hasNoAccount: true });
    expect(wrapper.find('nldd-search-field').exists()).toBe(false);
    expect(wrapper.find('[data-testid="search-hint"]').exists()).toBe(false);
  });

  it('puts the cursor in the field with a mouse, without scrolling the page', () => {
    const focus = vi.spyOn(HTMLElement.prototype, 'focus');
    wrapper = mountPage();

    expect(focus).toHaveBeenCalledTimes(1);
    expect(focus.mock.instances[0]).toBe(wrapper.get('nldd-search-field').element);
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
  });

  it('leaves the keyboard down on a phone', () => {
    stubPointer(false);
    const focus = vi.spyOn(HTMLElement.prototype, 'focus');
    wrapper = mountPage();
    expect(focus).not.toHaveBeenCalled();
  });

  it('takes "/" as "to the search field", and opens no list filter', async () => {
    stubPointer(false);
    wrapper = mountPage();
    const focus = vi.spyOn(HTMLElement.prototype, 'focus');
    const overlay = useSearchOverlay();

    overlay.open();
    await flushPromises();

    expect(overlay.isOpen.value).toBe(false);
    expect(focus.mock.instances).toEqual([wrapper.get('nldd-search-field').element]);
  });

  it('closes a list filter left open on the page before', async () => {
    useSearchOverlay().open();
    wrapper = mountPage();
    await flushPromises();
    expect(useSearchOverlay().isOpen.value).toBe(false);
  });
});

describe('Zoeken: typing', () => {
  describe('searches by itself', () => {
    beforeEach(() => {
      // Not setImmediate: flushPromises waits on it.
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it('after a pause in the typing, and not before', async () => {
      serve({ a: [page([hit('a1', 10)])], b: [page([])] });
      wrapper = mountPage();
      await emitOnField(wrapper, 'input', 'notaris');
      expect(session.terms.value).toBe('notaris');

      vi.advanceTimersByTime(599);
      await flushPromises();
      expect(ask).not.toHaveBeenCalled();
      expect(wrapper.find('[data-testid="search-results"]').exists()).toBe(false);

      vi.advanceTimersByTime(1);
      await flushPromises();
      expect(ask.mock.calls.map(([accountId, query]) => [accountId, query.terms])).toEqual([
        ['a', 'notaris'],
        ['b', 'notaris'],
      ]);
      expect(shown(wrapper)).toEqual(['a1']);
    });

    it('once for a word typed key by key', async () => {
      serve({ a: [page([])], b: [page([])] });
      wrapper = mountPage();
      for (const typed of ['not', 'nota', 'notar']) {
        await emitOnField(wrapper, 'input', typed);
        vi.advanceTimersByTime(500);
      }
      expect(ask).not.toHaveBeenCalled();

      vi.advanceTimersByTime(100);
      await flushPromises();
      expect(ask.mock.calls.map(([, query]) => query.terms)).toEqual(['notar', 'notar']);
    });

    it.each(['n', 'no', ' no ', '🙂🙂'])('not for %j: that waits for Enter', async (typed) => {
      serve({ a: [page([])], b: [page([])] });
      wrapper = mountPage();
      await emitOnField(wrapper, 'input', typed);
      vi.advanceTimersByTime(5000);
      await flushPromises();
      expect(ask).not.toHaveBeenCalled();

      await submit(wrapper, typed);
      expect(ask).toHaveBeenCalledTimes(2);
    });

    it('not a second time when Enter came before the pause was over', async () => {
      serve({ a: [page([])], b: [page([])] });
      wrapper = mountPage();
      await submit(wrapper, 'notaris');
      expect(ask).toHaveBeenCalledTimes(2);

      vi.advanceTimersByTime(5000);
      await flushPromises();
      expect(ask).toHaveBeenCalledTimes(2);
    });

    describe('so Enter after that', () => {
      async function typeAndWait(typed: string) {
        await emitOnField(wrapper, 'input', typed);
        vi.advanceTimersByTime(600);
        await flushPromises();
      }
      const enter = async (typed: string) => {
        await emitOnField(wrapper, 'search', typed);
        await flushPromises();
      };

      it('asks nothing again for what is on screen', async () => {
        serve({ a: [page([hit('a1', 10)])], b: [page([])] });
        wrapper = mountPage();
        await typeAndWait('notaris');
        expect(ask).toHaveBeenCalledTimes(2);

        await enter(' notaris ');
        expect(ask).toHaveBeenCalledTimes(2);
        expect(shown(wrapper)).toEqual(['a1']);
      });

      it('asks nothing again for what is on its way', async () => {
        const slow = deferred();
        serve({ a: [slow.promise], b: [page([])] });
        wrapper = mountPage();
        await typeAndWait('notaris');
        await enter('notaris');
        expect(ask).toHaveBeenCalledTimes(2);

        slow.resolve(page([hit('a1', 10)]));
        await flushPromises();
        expect(shown(wrapper)).toEqual(['a1']);
      });

      it('keeps the older hits that were added', async () => {
        serve({
          a: [page([hit('a3', 30)], { older_cursor: at(30) }), page([hit('a1', 10)])],
          b: [page([])],
        });
        wrapper = mountPage();
        await typeAndWait('notaris');
        await wrapper.get('[data-testid="search-older"]').trigger('click');
        await flushPromises();
        expect(shown(wrapper)).toEqual(['a3', 'a1']);

        await enter('notaris');
        expect(ask).toHaveBeenCalledTimes(3);
        expect(shown(wrapper)).toEqual(['a3', 'a1']);
      });

      it('does ask again when a server failed', async () => {
        serve({ a: [new Error('weg'), page([hit('a1', 10)])], b: [page([]), page([])] });
        wrapper = mountPage();
        await typeAndWait('notaris');
        await enter('notaris');
        expect(ask).toHaveBeenCalledTimes(4);
        expect(shown(wrapper)).toEqual(['a1']);
      });

      it('does ask again when Mattermost did not search', async () => {
        serve({
          a: [page([], { search_unavailable: true }), page([hit('a1', 10)])],
          b: [page([]), page([])],
        });
        wrapper = mountPage();
        await typeAndWait('notaris');
        await enter('notaris');
        expect(ask).toHaveBeenCalledTimes(4);
      });

      it('does ask again when a filter changed since', async () => {
        serve({ a: [page([]), page([])], b: [page([]), page([])] });
        wrapper = mountPage();
        await typeAndWait('notaris');
        session.filters.value = MINE;
        await enter('notaris');
        expect(ask).toHaveBeenCalledTimes(4);
        expect(ask.mock.calls[3][1].filters.only_mine).toBe(true);
      });

      it('does ask again when a server was linked since', async () => {
        serve({ a: [page([]), page([])], b: [page([])] });
        wrapper = mountPage({ accounts: [A] });
        await typeAndWait('notaris');
        expect(ask).toHaveBeenCalledTimes(1);

        targets.value = { ...targets.value, accounts: [A, B] };
        await enter('notaris');
        expect(ask.mock.calls.map(([id]) => id)).toEqual(['a', 'a', 'b']);
      });
    });

    it('not for the words it already searched on', async () => {
      serve({ a: [page([])], b: [page([])] });
      wrapper = mountPage();
      await submit(wrapper, 'notaris');

      await emitOnField(wrapper, 'input', 'notarissen');
      await emitOnField(wrapper, 'input', 'notaris ');
      vi.advanceTimersByTime(5000);
      await flushPromises();
      expect(ask).toHaveBeenCalledTimes(2);
    });

    it('and drops the results at once when the field is emptied', async () => {
      serve({ a: [page([hit('a1', 10)])], b: [page([])] });
      wrapper = mountPage();
      await submit(wrapper, 'notaris');
      expect(shown(wrapper)).toEqual(['a1']);

      await emitOnField(wrapper, 'input', '');
      expect(shown(wrapper)).toEqual([]);
      expect(wrapper.find('[data-testid="search-hint"]').exists()).toBe(true);
      expect(ask).toHaveBeenCalledTimes(2);
    });

    it('on the filters alone when the field is emptied with a filter set', async () => {
      serve({ a: [page([hit('a1', 10)]), page([hit('a2', 20)])], b: [page([]), page([])] });
      wrapper = mountPage();
      session.filters.value = MINE;
      await submit(wrapper, 'notaris');

      await emitOnField(wrapper, 'input', '');
      await flushPromises();
      expect(ask.mock.calls.map(([, query]) => query.terms)).toEqual(['notaris', 'notaris', '', '']);
      expect(shown(wrapper)).toEqual(['a2']);
    });

    it('not after the page was left', async () => {
      wrapper = mountPage();
      await emitOnField(wrapper, 'input', 'notaris');
      wrapper.unmount();
      wrapper = null;

      vi.advanceTimersByTime(5000);
      await flushPromises();
      expect(ask).not.toHaveBeenCalled();
    });

    describe('and coming back to the page', () => {
      function comeBack() {
        wrapper!.unmount();
        wrapper = mountPage();
      }

      it('searches after the pause on words typed just before leaving', async () => {
        serve({ a: [page([hit('a1', 10)]), page([hit('a2', 20)])], b: [page([]), page([])] });
        wrapper = mountPage();
        await submit(wrapper, 'notaris');
        await emitOnField(wrapper, 'input', 'begroting');
        ask.mockClear();
        comeBack();

        vi.advanceTimersByTime(599);
        await flushPromises();
        expect(ask).not.toHaveBeenCalled();
        expect(shown(wrapper)).toEqual(['a1']);

        vi.advanceTimersByTime(1);
        await flushPromises();
        expect(ask.mock.calls.map(([, query]) => query.terms)).toEqual(['begroting', 'begroting']);
        expect(shown(wrapper)).toEqual(['a2']);
      });

      it('drops the results at once when the field is empty', async () => {
        serve({ a: [page([hit('a1', 10)])], b: [page([])] });
        wrapper = mountPage();
        await submit(wrapper, 'notaris');
        session.terms.value = '';
        comeBack();
        await nextTick();

        expect(shown(wrapper)).toEqual([]);
        expect(wrapper.find('[data-testid="search-hint"]').exists()).toBe(true);
        expect(ask).toHaveBeenCalledTimes(2);
      });

      it.each(['no', ' notaris '])('starts nothing for %j after a search for "notaris"', async (typed) => {
        serve({ a: [page([hit('a1', 10)])], b: [page([])] });
        wrapper = mountPage();
        await submit(wrapper, 'notaris');
        await emitOnField(wrapper, 'input', typed);
        comeBack();

        vi.advanceTimersByTime(5000);
        await flushPromises();
        expect(ask).toHaveBeenCalledTimes(2);
        expect(shown(wrapper)).toEqual(['a1']);
      });
    });

    describe('while focus is elsewhere', () => {
      async function searchThenType() {
        serve({
          a: [page([hit('a1', 10)], { older_cursor: at(5) }), page([hit('a2', 20)])],
          b: [page([]), page([])],
        });
        wrapper = mountPage();
        await submit(wrapper, 'notaris');
        await emitOnField(wrapper, 'input', 'notarissen');
      }
      async function pause() {
        vi.advanceTimersByTime(600);
        await flushPromises();
        expect(shown(wrapper!)).toEqual(['a2']);
      }

      it.each(['[data-post="a1"]', '[data-testid="search-older"]'])(
        'takes focus from %s back to the field when the old results go',
        async (selector) => {
          await searchThenType();
          const old = wrapper!.get<HTMLElement>(selector).element;
          old.focus();
          expect(document.activeElement).toBe(old);

          await pause();
          expect(document.activeElement).toBe(wrapper!.get('nldd-search-field').element);
        },
      );

      it('leaves focus on what stays', async () => {
        await searchThenType();
        const filters = wrapper!.get<HTMLElement>('[data-testid="search-filters-open"]').element;
        filters.focus();
        await pause();
        expect(document.activeElement).toBe(filters);
      });

      // On a phone, focus in the field brings up the keyboard.
      it('leaves focus nowhere when it was nowhere', async () => {
        await searchThenType();
        (document.activeElement as HTMLElement).blur();
        await pause();
        expect(document.activeElement).toBe(document.body);
      });
    });

    describe('and typing on while the account list loads', () => {
      async function waitForAccounts() {
        wrapper = mountPage({ accounts: [], isLoading: true });
        await emitOnField(wrapper, 'input', 'notaris');
        vi.advanceTimersByTime(600);
        await nextTick();
        expect(wrapper.find('nldd-activity-indicator').exists()).toBe(true);
      }
      async function accountsArrive() {
        targets.value = { ...targets.value, accounts: [A], isLoading: false };
        await flushPromises();
      }

      it.each(['', 'no'])('withdraws the waiting search for %j', async (typed) => {
        await waitForAccounts();
        await emitOnField(wrapper!, 'input', typed);
        expect(wrapper!.find('nldd-activity-indicator').exists()).toBe(false);
        expect(wrapper!.find('[data-testid="search-hint"]').exists()).toBe(true);

        await accountsArrive();
        vi.advanceTimersByTime(5000);
        await flushPromises();
        expect(ask).not.toHaveBeenCalled();
      });

      it('waits again with the new words after the next pause', async () => {
        serve({ a: [page([])] });
        await waitForAccounts();
        await emitOnField(wrapper!, 'input', 'notarissen');
        vi.advanceTimersByTime(600);
        await nextTick();
        expect(wrapper!.find('nldd-activity-indicator').exists()).toBe(true);

        await accountsArrive();
        expect(ask.mock.calls.map(([, query]) => query.terms)).toEqual(['notarissen']);
      });
    });
  });

  describe('a word of one or two characters', () => {
    const LINE = 'Op een woord van één of twee tekens zoek je met Enter.';
    const line = () => wrapper!.get('[data-testid="search-short-words"]');
    const pause = async (ms = 600) => {
      vi.advanceTimersByTime(ms);
      await nextTick();
    };

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it.each(['H', 'HR', ' HR ', '🙂🙂'])('says that %j needs Enter, until Enter searched it', async (typed) => {
      serve({ a: [page([])], b: [page([])] });
      wrapper = mountPage();
      const region = line().element;
      expect(line().attributes('role')).toBe('status');
      expect(line().text()).toBe('');
      // Out of the flow, so it adds no gap.
      expect(line().classes()).toContain('visually-hidden');

      await emitOnField(wrapper, 'input', typed);
      await pause();
      expect(line().element).toBe(region);
      expect(line().text()).toBe(LINE);
      expect(line().classes()).not.toContain('visually-hidden');

      await emitOnField(wrapper, 'search', typed);
      await flushPromises();
      expect(line().element).toBe(region);
      expect(line().text()).toBe('');
    });

    it('says nothing on the way to a longer word', async () => {
      serve({ a: [page([])], b: [page([])] });
      wrapper = mountPage();
      for (const typed of ['n', 'no', 'not']) {
        await emitOnField(wrapper, 'input', typed);
        await pause(599);
        expect(line().text()).toBe('');
      }
      await pause(5000);
      await flushPromises();
      expect(line().text()).toBe('');
    });

    it('keeps saying so while the second character comes', async () => {
      wrapper = mountPage();
      await emitOnField(wrapper, 'input', 'H');
      await pause();
      await emitOnField(wrapper, 'input', 'HR');
      expect(line().text()).toBe(LINE);
    });

    it('says so for words the page comes back to', async () => {
      session.terms.value = 'HR';
      wrapper = mountPage();
      expect(line().text()).toBe('');
      await pause();
      expect(line().text()).toBe(LINE);
    });

    it('says so above the results of the words before, which stay', async () => {
      serve({ a: [page([hit('a1', 10)])], b: [page([])] });
      wrapper = mountPage();
      await submit(wrapper, 'notaris');
      expect(line().text()).toBe('');

      await emitOnField(wrapper, 'input', 'HR');
      await pause();
      expect(line().text()).toBe(LINE);
      expect(shown(wrapper)).toEqual(['a1']);
    });

    it.each(['', '  ', 'HRM'])('says nothing once the field holds %j', async (typed) => {
      wrapper = mountPage();
      await emitOnField(wrapper, 'input', 'HR');
      await pause();
      expect(line().text()).toBe(LINE);
      await emitOnField(wrapper, 'input', typed);
      expect(line().text()).toBe('');
    });

    it('says nothing after Enter while the account list loads', async () => {
      wrapper = mountPage({ accounts: [], isLoading: true });
      await submit(wrapper, 'HR');
      await pause(5000);
      expect(line().text()).toBe('');
    });

    it('leaves no timer behind', async () => {
      wrapper = mountPage();
      await emitOnField(wrapper, 'input', 'HR');
      expect(vi.getTimerCount()).toBe(1);
      wrapper.unmount();
      wrapper = null;
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  it('lists channels and conversations by name while typing, from what the app already holds', async () => {
    wrapper = mountPage({
      items: [
        target('ch-1', { display_name: 'Notarissen' }),
        target('ch-2', { display_name: 'Algemeen' }),
        target('ch-3', { display_name: 'Notulen', accountId: 'b', accountLabel: 'Gemeente' }),
      ],
    });
    expect(wrapper.find('[data-testid="name-matches"]').exists()).toBe(false);

    await emitOnField(wrapper, 'input', 'n');
    expect(wrapper.find('[data-testid="name-matches"]').exists()).toBe(false);

    await emitOnField(wrapper, 'input', 'not');
    const cells = wrapper.findAll('[data-testid="name-matches"] nldd-text-cell');
    expect(cells.map((c) => c.attributes('text'))).toEqual(['Notarissen', 'Notulen']);
    // Two servers are connected, so a row says which one.
    expect(cells.map((c) => c.attributes('supporting-text'))).toEqual([
      'Digitale Overheid, Rijksoverheid',
      'Digitale Overheid, Gemeente',
    ]);
    expect(wrapper.findAll('[data-testid="name-matches"] nldd-list-item').map((r) => r.attributes('href'))).toEqual([
      '/kanalen/a/ch-1',
      '/kanalen/b/ch-3',
    ]);
    expect(ask).not.toHaveBeenCalled();
  });

  it('lists what lives in Waggle between the names and the messages, without asking Mattermost', async () => {
    own({ notes: ['Notaris bellen'], drafts: ['Beste notaris'] });
    serve({ a: [page([])], b: [page([])] });
    wrapper = mountPage({ items: [target('ch-1', { display_name: 'Notarissen' })] });

    await emitOnField(wrapper, 'input', 'notaris');
    const ownCells = wrapper.findAll('[data-testid="own-matches"] nldd-text-cell');
    expect(ownCells.map((c) => c.get('p').text())).toEqual(['Notaris bellen', 'Beste notaris']);
    expect(ownCells[0].attributes('supporting-text')).toBe('Notitie bij een bericht uit Notarissen');
    expect(ask).not.toHaveBeenCalled();

    await submit(wrapper, 'notaris');
    expect(wrapper.findAll('h2').map((title) => title.text())).toEqual([
      'Kanalen en gesprekken', 'In Waggle', 'Berichten',
    ]);
  });

  it('leaves Waggle out under a filter it cannot answer, with the live region in place', async () => {
    own({ notes: ['Notaris bellen'] });
    wrapper = mountPage();
    await emitOnField(wrapper, 'input', 'notaris');
    expect(wrapper.find('[data-testid="own-matches"]').exists()).toBe(true);
    const region = wrapper.get('[data-testid="own-matches-status"]').element;

    session.filters.value = IN_CHANNEL_ON_A;
    await nextTick();
    expect(wrapper.find('[data-testid="own-matches"]').exists()).toBe(false);
    expect(wrapper.get('[data-testid="own-matches-status"]').element).toBe(region);

    // This one says nothing about what is in Waggle.
    session.filters.value = { ...EMPTY_FILTERS, includeArchived: false };
    await nextTick();
    expect(wrapper.find('[data-testid="own-matches"]').exists()).toBe(true);
  });

  it('takes focus back in the field when the last row of Waggle is gone', async () => {
    own({ drafts: ['Beste notaris'] });
    stubPointer(false);
    wrapper = mountPage();
    await emitOnField(wrapper, 'input', 'notaris');
    wrapper.getComponent({ name: 'OwnMatches' }).vm.$emit('focusLost');
    expect(document.activeElement).toBe(wrapper.get('nldd-search-field').element);
  });

  it('ignores an input event that carries no value', async () => {
    wrapper = mountPage();
    await emitOnField(wrapper, 'input', 'notaris');
    wrapper.get('nldd-search-field').element.dispatchEvent(new Event('input'));
    await nextTick();
    expect(session.terms.value).toBe('notaris');
  });
});

describe('Zoeken: searching', () => {
  it('searches every server on submit and merges the hits, newest first', async () => {
    serve({ a: [page([hit('a3', 30), hit('a1', 10)])], b: [page([hit('b2', 20)])] });
    wrapper = mountPage();
    await submit(wrapper, 'notaris');

    expect(ask).toHaveBeenCalledTimes(2);
    expect(ask.mock.calls.map(([id, query]) => [id, query.terms])).toEqual([
      ['a', 'notaris'],
      ['b', 'notaris'],
    ]);
    expect(shown(wrapper)).toEqual(['a3', 'b2', 'a1']);
    expect(wrapper.get('[data-testid="search-results"] h2').text()).toBe('Berichten');
    expect(wrapper.find('[data-testid="search-hint"]').exists()).toBe(false);
    expect(count(wrapper)).toBe('3 treffers');
    expect(wrapper.get('[data-testid="search-count"]').attributes('role')).toBe('status');
    expect(wrapper.get('[data-testid="search-end"]').text()).toBe('Dit zijn alle treffers.');
  });

  it('hands each hit its own server, user, link and whether to name the server', async () => {
    serve({
      a: [page([hit('a1', 10)])],
      b: [
        page([hit('b2', 20)], {
          current_user: { user_id: 'me-b', username: 'ik', display_name: 'Ik', mine: true, avatar_version: 0 },
          channels: { c1: { ...HEADER, channel_type: 'D', team_id: null, team_name: null } },
        }),
      ],
    });
    wrapper = mountPage();
    await submit(wrapper, 'notaris');

    const [fromB, fromA] = wrapper.findAllComponents({ name: 'SearchHit' });
    expect(fromB.props('hit')).toMatchObject({ accountId: 'b', accountLabel: 'Gemeente', channelId: 'c1' });
    expect(fromB.props('currentUser')).toMatchObject({ user_id: 'me-b' });
    expect(fromB.props('showServer')).toBe(true);
    // No team: Mattermost's redirect route. The API suffix is not part of the link.
    expect(fromB.props('permalink')).toBe('https://mm.gemeente.example/_redirect/pl/b2');
    expect(fromA.props('currentUser')).toMatchObject({ user_id: 'me' });
    expect(fromA.props('permalink')).toBe('https://mm.rijk.example/digitale-overheid/pl/a1');
  });

  it('does not name the server with one account, and has no link while the accounts load', async () => {
    useAccounts.mockReturnValue({ data: ref(undefined) });
    serve({ a: [page([hit('a1', 10)])] });
    wrapper = mountPage({ accounts: [A] });
    await submit(wrapper, 'notaris');

    const only = wrapper.getComponent({ name: 'SearchHit' });
    expect(only.props('showServer')).toBe(false);
    expect(only.props('permalink')).toBeNull();
    expect(count(wrapper)).toBe('1 treffer');
  });

  it('says it is searching, and holds the list back until every server answered', async () => {
    const slow = deferred();
    serve({ a: [page([hit('a1', 10)])], b: [slow.promise] });
    wrapper = mountPage();
    await submit(wrapper, 'notaris');

    const indicator = wrapper.get('nldd-activity-indicator');
    expect(indicator.attributes('text')).toBe('Zoeken...');
    expect(indicator.attributes('show-text')).toBeDefined();
    // A later server can move the cutoff up and take shown hits away again.
    expect(shown(wrapper)).toEqual([]);
    expect(count(wrapper)).toBe('');
    expect(wrapper.find('[data-testid="search-no-hits"]').exists()).toBe(false);

    slow.resolve(page([hit('b2', 20)]));
    await flushPromises();
    expect(wrapper.find('nldd-activity-indicator').exists()).toBe(false);
    expect(shown(wrapper)).toEqual(['b2', 'a1']);
  });

  it('waits for the account list instead of searching no server', async () => {
    serve({ a: [page([hit('a1', 10)])] });
    wrapper = mountPage({ accounts: [], isLoading: true });
    await submit(wrapper, 'notaris');

    expect(ask).not.toHaveBeenCalled();
    expect(wrapper.get('nldd-activity-indicator').attributes('text')).toBe('Zoeken...');
    expect(wrapper.find('[data-testid="search-no-hits"]').exists()).toBe(false);

    targets.value = { ...targets.value, accounts: [A], isLoading: false };
    await flushPromises();
    expect(ask).toHaveBeenCalledTimes(1);
    expect(shown(wrapper)).toEqual(['a1']);
  });

  it.each(['', '   ', '\n\t'])('asks nothing for %j without a filter', async (value) => {
    wrapper = mountPage();
    await submit(wrapper, value);

    expect(ask).not.toHaveBeenCalled();
    expect(wrapper.find('[data-testid="search-hint"]').exists()).toBe(true);
  });

  it('sends awkward words as typed, trimmed and nothing more', async () => {
    serve({ a: [page([])], b: [page([])] });
    wrapper = mountPage();
    const typed = '  één "exacte zin" 🙂 -weg begin* d\'Angelo <b>  ';
    await submit(wrapper, typed);

    expect(ask.mock.calls[0][1].terms).toBe('één "exacte zin" 🙂 -weg begin* d\'Angelo <b>');
    // The field keeps what was typed.
    expect(session.terms.value).toBe(typed);
  });

  it('goes back to the hint when the field is emptied and submitted', async () => {
    serve({ a: [page([hit('a1', 10)])], b: [page([])] });
    wrapper = mountPage();
    await submit(wrapper, 'notaris');
    expect(shown(wrapper)).toEqual(['a1']);

    await submit(wrapper, '');
    expect(shown(wrapper)).toEqual([]);
    expect(wrapper.find('[data-testid="search-hint"]').exists()).toBe(true);
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it('opens an image of a hit in the lightbox', async () => {
    serve({ a: [page([hit('a1', 10)])], b: [page([])] });
    wrapper = mountPage();
    await submit(wrapper, 'notaris');
    expect(wrapper.find('[data-testid="lightbox"]').exists()).toBe(false);

    wrapper.getComponent({ name: 'SearchHit' }).vm.$emit('openImages', [{ src: '/api/mm/file/f1?account_id=a', alt: 'foto' }], 0);
    await nextTick();
    expect(wrapper.get('[data-testid="lightbox"]').attributes('data-src')).toBe('/api/mm/file/f1?account_id=a');
  });
});

describe('Zoeken: arrow down in the search field', () => {
  const field = () => wrapper!.get('nldd-search-field').element;

  async function searchWithHits(state: Partial<AllTargetsState> = {}) {
    serve({ a: [page([hit('a2', 20), hit('a1', 10)])], b: [page([])] });
    wrapper = mountPage(state);
    await submit(wrapper, 'notaris');
    expect(document.activeElement).toBe(field());
  }

  it('goes to the first name match, before any hit', async () => {
    await searchWithHits({
      items: [target('ch-1', { display_name: 'Notarissen' }), target('ch-2', { display_name: 'Notarisweg' })],
    });

    const event = press(field(), 'ArrowDown');
    expect(document.activeElement).toBe(wrapper!.get('[data-testid="name-matches"] nldd-list-item').element);
    expect(event.defaultPrevented).toBe(true);
  });

  it('goes to the first row of Waggle when no name matches, before any hit', async () => {
    own({ drafts: ['Beste notaris'] });
    await searchWithHits({ items: [target('ch-2', { display_name: 'Algemeen' })] });

    const event = press(field(), 'ArrowDown');
    expect(document.activeElement).toBe(wrapper!.get('[data-testid="own-matches"] nldd-list-item').element);
    expect(event.defaultPrevented).toBe(true);
  });

  it('goes to the first name match before a row of Waggle', async () => {
    own({ drafts: ['Beste notaris'] });
    await searchWithHits({ items: [target('ch-1', { display_name: 'Notarissen' })] });

    press(field(), 'ArrowDown');
    expect(document.activeElement).toBe(wrapper!.get('[data-testid="name-matches"] nldd-list-item').element);
  });

  it('goes to the first hit when no name matches', async () => {
    await searchWithHits({ items: [target('ch-2', { display_name: 'Algemeen' })] });

    const event = press(field(), 'ArrowDown');
    expect(document.activeElement?.getAttribute('data-post')).toBe('a2');
    expect(event.defaultPrevented).toBe(true);
  });

  it.each(PRESSES_LEFT_ALONE)('is left alone %s', async (_, init) => {
    await searchWithHits({ items: [target('ch-1', { display_name: 'Notarissen' })] });

    expect(press(field(), 'ArrowDown', init).defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(field());
  });

  it('is left alone before a search and without hits', async () => {
    serve({ a: [page([])], b: [page([])] });
    wrapper = mountPage();
    expect(press(field(), 'ArrowDown').defaultPrevented).toBe(false);

    await submit(wrapper, 'notaris');
    expect(wrapper.find('[data-testid="search-no-hits"]').exists()).toBe(true);
    expect(press(field(), 'ArrowDown').defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(field());
  });

  it.each(['ArrowUp', 'ArrowRight', 'Enter', 'j'])('leaves %s alone', async (key) => {
    await searchWithHits();
    expect(press(field(), key).defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(field());
  });
});

describe('Zoeken: arrow keys between hits', () => {
  const focusedHit = () => document.activeElement?.getAttribute('data-post');

  /** Three hits, with focus on the one asked for. */
  async function onHit(id: string): Promise<HTMLElement> {
    serve({ a: [page([hit('a3', 30), hit('a2', 20), hit('a1', 10)])], b: [page([])] });
    wrapper = mountPage();
    await submit(wrapper, 'notaris');
    const li = wrapper.get<HTMLElement>(`[data-post="${id}"]`).element;
    li.focus();
    expect(focusedHit()).toBe(id);
    return li;
  }

  it.each([
    ['ArrowDown', 'a1'],
    ['ArrowUp', 'a3'],
  ])('%s goes to the hit beside it', async (key, expected) => {
    const event = press(await onHit('a2'), key);
    expect(focusedHit()).toBe(expected);
    expect(event.defaultPrevented).toBe(true);
  });

  it.each([
    ['ArrowUp', 'first', 'a3'],
    ['ArrowDown', 'last', 'a1'],
  ])('%s does nothing on the %s hit', async (key, _, id) => {
    const event = press(await onHit(id), key);
    expect(focusedHit()).toBe(id);
    expect(event.defaultPrevented).toBe(false);
  });

  it.each(PRESSES_LEFT_ALONE)('are left alone %s', async (_, init) => {
    const li = await onHit('a2');
    expect(press(li, 'ArrowDown', init).defaultPrevented).toBe(false);
    expect(press(li, 'ArrowUp', init).defaultPrevented).toBe(false);
    expect(focusedHit()).toBe('a2');
  });

  it('leaves the other keys alone', async () => {
    const li = await onHit('a2');
    expect(press(li, 'ArrowRight').defaultPrevented).toBe(false);
    expect(press(li, 'Enter').defaultPrevented).toBe(false);
    expect(focusedHit()).toBe('a2');
  });

  it.each(['a', 'textarea', 'li'])('leaves a key from a <%s> inside a hit alone', async (tag) => {
    const inner = document.createElement(tag);
    inner.tabIndex = 0;
    (await onHit('a2')).append(inner);
    inner.focus();

    expect(press(inner, 'ArrowDown').defaultPrevented).toBe(false);
    expect(press(inner, 'ArrowUp').defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(inner);
  });
});

describe('Zoeken: what the user typed stays in memory', () => {
  it('writes the words to no storage and no URL', async () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    const pushState = vi.spyOn(window.history, 'pushState');
    const replaceState = vi.spyOn(window.history, 'replaceState');
    const before = window.location.href;
    serve({ a: [page([hit('a1', 10)])], b: [new ApiError(502, { detail: 'Mattermost kon niet zoeken.' }, 'x')] });
    wrapper = mountPage({ items: [target('ch-1', { display_name: 'Geheimzinnig' })] });

    await submit(wrapper, 'geheim');

    expect(setItem).not.toHaveBeenCalled();
    expect(pushState).not.toHaveBeenCalled();
    expect(replaceState).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
    expect(window.location.href).toBe(before);
    expect(JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage })).not.toContain('geheim');
    // Nor in what the page shows about a failure.
    expect(wrapper.get('[data-testid="search-partly-failed"]').html()).not.toContain('geheim');
  });

  it('shows the same field, filters and results after coming back, without asking again', async () => {
    serve({ a: [page([hit('a3', 30)], { older_cursor: at(5) })], b: [page([hit('b2', 20)])] });
    session.filters.value = { ...MINE };
    wrapper = mountPage();
    await submit(wrapper, 'notaris');
    expect(shown(wrapper)).toEqual(['a3', 'b2']);
    ask.mockClear();
    wrapper.unmount();

    wrapper = mountPage();
    await flushPromises();

    expect(ask).not.toHaveBeenCalled();
    // The stub is a bare element: Vue writes the bound value as an attribute.
    expect(wrapper.get('nldd-search-field').attributes('value')).toBe('notaris');
    expect(tokenTexts(wrapper)).toEqual(['Alleen mijn berichten']);
    expect(shown(wrapper)).toEqual(['a3', 'b2']);
    expect(wrapper.find('[data-testid="search-older"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="search-hint"]').exists()).toBe(false);
  });
});

describe('Zoeken: when the linked servers change', () => {
  const linked = (...ids: string[]) => ({
    accounts: ids.map((id) => ({ id, label: id, base_url: `https://${id}.example` })),
  });
  const IN_X_ON_B = { accountId: 'b', channelId: 'c9', label: 'X' };

  it('comes back without the hits and filters of a server that was unlinked', async () => {
    serve({ a: [page([hit('a1', 10)]), page([hit('a1', 10)])], b: [page([hit('b2', 20)])] });
    wrapper = mountPage();
    await submit(wrapper, 'notaris');
    session.filters.value = { ...EMPTY_FILTERS, channels: [IN_X_ON_B] };
    await nextTick();
    expect(shown(wrapper)).toEqual(['b2', 'a1']);
    expect(tokenTexts(wrapper)).toEqual(['In X']);
    wrapper.unmount();

    useAccounts.mockReturnValue({ data: ref(linked('a')) });
    wrapper = mountPage({ accounts: [A] });
    expect(shown(wrapper)).toEqual(['a1']);
    expect(tokenTexts(wrapper)).toEqual([]);

    ask.mockClear();
    await submit(wrapper, 'notarissen');
    expect(ask.mock.calls.map(([id]) => id)).toEqual(['a']);
    expect(wrapper.find('[data-testid="search-none-asked"]').exists()).toBe(false);
  });

  it('shows another user in the same tab nothing of the one before', async () => {
    const data = ref(linked('a', 'b'));
    useAccounts.mockReturnValue({ data });
    serve({ a: [page([hit('a1', 10)])], b: [page([])] });
    wrapper = mountPage();
    await submit(wrapper, 'geheim');
    expect(shown(wrapper)).toEqual(['a1']);

    data.value = linked('c');
    await nextTick();
    expect(shown(wrapper)).toEqual([]);
    expect(wrapper.get('nldd-search-field').attributes('value')).toBe('');
    expect(wrapper.find('[data-testid="search-hint"]').exists()).toBe(true);
  });

  it('keeps everything while the account list loads', async () => {
    serve({ a: [page([hit('a1', 10)])], b: [page([])] });
    wrapper = mountPage();
    await submit(wrapper, 'notaris');
    wrapper.unmount();

    const data = ref<ReturnType<typeof linked> | undefined>(undefined);
    useAccounts.mockReturnValue({ data });
    wrapper = mountPage({ accounts: [], isLoading: true });
    expect(shown(wrapper)).toEqual(['a1']);

    data.value = linked('a', 'b');
    await nextTick();
    expect(shown(wrapper)).toEqual(['a1']);
    expect(session.terms.value).toBe('notaris');
  });
});

describe('Zoeken: filters', () => {
  it('opens the sheet from the Filters button and closes it again', async () => {
    wrapper = mountPage();
    const button = wrapper.get('[data-testid="search-filters-open"]');
    expect(button.attributes('text')).toBe('Filters');
    expect(button.attributes('accessible-label')).toBeUndefined();
    // Mounted from the start: the sheet opens and closes by its `open`.
    expect(sheet(wrapper).props('open')).toBe(false);
    expect(wrapper.find('nldd-token').exists()).toBe(false);

    await button.trigger('click');
    expect(sheet(wrapper).props('open')).toBe(true);

    sheet(wrapper).vm.$emit('close');
    await nextTick();
    expect(sheet(wrapper).props('open')).toBe(false);
    expect(ask).not.toHaveBeenCalled();
  });

  it('searches with the applied filters, shows them as tokens and counts them on the button', async () => {
    serve({ a: [page([hit('a1', 10)])] });
    wrapper = mountPage();
    await emitOnField(wrapper, 'input', 'notaris');

    sheet(wrapper).vm.$emit('update:filters', { ...IN_CHANNEL_ON_A, onlyMine: true });
    await flushPromises();

    // The channel lives on one server, so only that one is asked.
    expect(ask).toHaveBeenCalledTimes(1);
    expect(ask.mock.calls[0][0]).toBe('a');
    expect(ask.mock.calls[0][1]).toMatchObject({
      terms: 'notaris',
      filters: { only_mine: true, channel_ids: ['c1'] },
    });
    expect(sheet(wrapper).props('filters')).toMatchObject({ onlyMine: true });
    expect(tokenTexts(wrapper)).toEqual(['Alleen mijn berichten', 'In Algemeen']);
    expect(wrapper.findAll('nldd-token').every((t) => t.attributes('control') === 'dismiss')).toBe(true);

    const button = wrapper.get('[data-testid="search-filters-open"]');
    expect(button.attributes('text')).toBe('Filters (2)');
    expect(button.attributes('accessible-label')).toBe('Filters, 2 actief');
    expect(shown(wrapper)).toEqual(['a1']);
    // Not an error: the other server cannot hold a match.
    expect(wrapper.get('[data-testid="search-skipped"]').text()).toContain('Niet gezocht op Gemeente');
    expect(wrapper.find('[data-testid="search-failed"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="search-partly-failed"]').exists()).toBe(false);
  });

  it('searches on a filter alone, without a word', async () => {
    serve({ a: [page([hit('a1', 10)])], b: [page([])] });
    wrapper = mountPage();
    sheet(wrapper).vm.$emit('update:filters', MINE);
    await flushPromises();

    expect(ask.mock.calls.map(([id, query]) => [id, query.terms, query.filters.only_mine])).toEqual([
      ['a', '', true],
      ['b', '', true],
    ]);
    expect(shown(wrapper)).toEqual(['a1']);
  });

  it('searches again without a removed filter, and moves focus to the Filters button', async () => {
    serve({ a: [page([hit('a1', 10)]), page([hit('a1', 10), hit('a0', 5)])], b: [page([])] });
    wrapper = mountPage();
    await emitOnField(wrapper, 'input', 'notaris');
    sheet(wrapper).vm.$emit('update:filters', { ...IN_CHANNEL_ON_A, onlyMine: true });
    await flushPromises();
    ask.mockClear();
    const focus = vi.spyOn(HTMLElement.prototype, 'focus');

    // On the token itself: it carries the listener.
    wrapper.findAll('nldd-token')[1].element.dispatchEvent(new CustomEvent('dismiss'));
    await flushPromises();

    expect(tokenTexts(wrapper)).toEqual(['Alleen mijn berichten']);
    expect(ask.mock.calls.map(([id, query]) => [id, query.filters.channel_ids])).toEqual([
      ['a', []],
      ['b', []],
    ]);
    expect(shown(wrapper)).toEqual(['a1', 'a0']);
    expect(focus.mock.instances.at(-1)).toBe(wrapper.get('[data-testid="search-filters-open"]').element);
  });

  it('removes a filter without searching when nothing was searched yet', async () => {
    session.filters.value = { ...MINE };
    wrapper = mountPage();
    expect(tokenTexts(wrapper)).toEqual(['Alleen mijn berichten']);

    wrapper.get('nldd-token').element.dispatchEvent(new CustomEvent('dismiss'));
    await flushPromises();

    expect(wrapper.find('nldd-token').exists()).toBe(false);
    expect(wrapper.find('[data-testid="search-filter-tokens"]').exists()).toBe(false);
    expect(ask).not.toHaveBeenCalled();
    expect(wrapper.find('[data-testid="search-hint"]').exists()).toBe(true);
  });

  it('drops the results when the last filter of a wordless search goes', async () => {
    serve({ a: [page([hit('a1', 10)])], b: [page([])] });
    wrapper = mountPage();
    sheet(wrapper).vm.$emit('update:filters', MINE);
    await flushPromises();
    ask.mockClear();

    wrapper.get('nldd-token').element.dispatchEvent(new CustomEvent('dismiss'));
    await flushPromises();

    expect(ask).not.toHaveBeenCalled();
    expect(shown(wrapper)).toEqual([]);
    expect(wrapper.find('[data-testid="search-hint"]').exists()).toBe(true);
  });

  it('says so when the filters leave no server to ask', async () => {
    wrapper = mountPage();
    sheet(wrapper).vm.$emit('update:filters', {
      ...IN_CHANNEL_ON_A,
      people: [{ accountId: 'b', userId: 'u9', label: 'Noor Bakker' }],
    });
    await flushPromises();

    expect(ask).not.toHaveBeenCalled();
    expect(banner(wrapper, 'search-none-asked').attributes('text')).toBe('Deze filters sluiten elkaar uit');
    expect(count(wrapper)).toBe('Niet gezocht, je filters sluiten elkaar uit');
    expect(wrapper.find('[data-testid="search-no-hits"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="search-skipped"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="search-failed"]').exists()).toBe(false);
  });
});

describe('Zoeken: when a search goes wrong', () => {
  const mattermostDown = () => new ApiError(502, { detail: 'Mattermost reageerde niet op tijd.' }, 'x');

  it.each([
    [() => mattermostDown(), 'Mattermost reageerde niet op tijd.'],
    [
      () => new ApiError(503, { detail: 'Mattermost krijgt nu te veel verzoeken. Probeer het over een minuut opnieuw.' }, 'x'),
      'Mattermost krijgt nu te veel verzoeken. Probeer het over een minuut opnieuw.',
    ],
    [
      () => new ApiError(429, { error: 'Rate limit exceeded: 30 per 1 minute' }, 'x'),
      'Je zoekt te vaak achter elkaar. Probeer het over een minuut opnieuw.',
    ],
    [
      () => new ApiError(401, { detail: 'Je Mattermost-token is niet meer geldig.' }, 'x'),
      'Zoeken kan niet tot de Mattermost-koppeling is hersteld.',
    ],
    [
      () => new ApiError(404, { detail: 'account not found' }, 'x'),
      'Zoeken kan niet tot de Mattermost-koppeling is hersteld.',
    ],
    [
      () => new ApiError(404, { detail: 'channel not found' }, 'x'),
      'Een kanaal of persoon uit je filters is niet meer te vinden. Haal dat filter weg en zoek opnieuw.',
    ],
    [
      () => new ApiError(422, { detail: [{ msg: 'String should have at most 200 characters' }] }, 'x'),
      'Deze zoekopdracht kan niet worden uitgevoerd. Pas je zoekwoorden of filters aan.',
    ],
    [() => new ApiError(500, null, 'x'), 'Mattermost is niet bereikbaar.'],
    [() => new TypeError('Failed to fetch'), 'Mattermost is niet bereikbaar.'],
  ])('says why when every server failed (%#)', async (error, text) => {
    serve({ a: [error()], b: [error()] });
    wrapper = mountPage();
    await submit(wrapper, 'notaris');

    const failed = banner(wrapper, 'search-failed');
    expect(failed.attributes('variant')).toBe('critical');
    expect(failed.attributes('text')).toBe(text);
    expect(failed.get('nldd-button').attributes('text')).toBe('Opnieuw proberen');
    expect(wrapper.find('[data-testid="search-no-hits"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="search-end"]').exists()).toBe(false);
    expect(count(wrapper)).toBe('');
  });

  it('falls back to the general text when the servers failed for different reasons', async () => {
    serve({ a: [mattermostDown()], b: [new ApiError(502, { detail: 'Mattermost kon niet zoeken.' }, 'x')] });
    wrapper = mountPage();
    await submit(wrapper, 'notaris');
    expect(banner(wrapper, 'search-failed').attributes('text')).toBe('Mattermost is niet bereikbaar.');
  });

  it('asks every failed server again on "Opnieuw proberen"', async () => {
    serve({
      a: [mattermostDown(), page([hit('a1', 10)])],
      b: [mattermostDown(), page([hit('b2', 20)])],
    });
    wrapper = mountPage();
    await submit(wrapper, 'notaris');
    ask.mockClear();

    await banner(wrapper, 'search-failed').get('nldd-button').trigger('click');
    await flushPromises();

    expect(ask.mock.calls.map(([id, query]) => [id, query.terms])).toEqual([
      ['a', 'notaris'],
      ['b', 'notaris'],
    ]);
    expect(wrapper.find('[data-testid="search-failed"]').exists()).toBe(false);
    expect(shown(wrapper)).toEqual(['b2', 'a1']);
  });

  it('names the server that failed and still shows the other one', async () => {
    serve({ a: [page([hit('a1', 10)])], b: [mattermostDown(), page([hit('b2', 20)])] });
    wrapper = mountPage();
    await submit(wrapper, 'notaris');

    expect(wrapper.find('[data-testid="search-failed"]').exists()).toBe(false);
    const warning = banner(wrapper, 'search-partly-failed');
    expect(warning.attributes('variant')).toBe('warning');
    expect(warning.attributes('size')).toBe('sm');
    expect(warning.attributes('text')).toBe(
      'Zoeken in Gemeente is niet gelukt. De andere account(s) worden wel getoond.',
    );
    expect(warning.attributes('supporting-text')).toBe('Mattermost reageerde niet op tijd.');
    expect(shown(wrapper)).toEqual(['a1']);
    // One server is missing from the list, so these are not all hits.
    expect(wrapper.find('[data-testid="search-end"]').exists()).toBe(false);

    ask.mockClear();
    await warning.get('nldd-button').trigger('click');
    await flushPromises();
    expect(ask.mock.calls.map(([id]) => id)).toEqual(['b']);
    expect(shown(wrapper)).toEqual(['b2', 'a1']);
    expect(wrapper.find('[data-testid="search-partly-failed"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="search-end"]').exists()).toBe(true);
  });

  describe('focus after "Opnieuw proberen"', () => {
    const retryButton = (id: string) => banner(wrapper!, id).get('nldd-button').element as HTMLElement;

    async function pressRetry(id: string) {
      const button = retryButton(id);
      button.focus();
      expect(document.activeElement).toBe(button);
      button.click();
      await nextTick();
    }

    it('goes to the first hit', async () => {
      serve({ a: [page([hit('a1', 10)])], b: [mattermostDown(), page([hit('b2', 20)])] });
      wrapper = mountPage();
      await submit(wrapper, 'notaris');
      await pressRetry('search-partly-failed');
      await flushPromises();

      expect(document.activeElement?.getAttribute('data-post')).toBe('b2');
    });

    it('goes to the new button when it failed again and there is no hit', async () => {
      serve({ a: [mattermostDown(), page([])], b: [mattermostDown(), mattermostDown()] });
      wrapper = mountPage();
      await submit(wrapper, 'notaris');
      await pressRetry('search-failed');
      await flushPromises();

      expect(document.activeElement).toBe(retryButton('search-partly-failed'));
    });

    it('goes to the search field when nothing was found', async () => {
      serve({ a: [page([])], b: [mattermostDown(), page([])] });
      wrapper = mountPage();
      await submit(wrapper, 'notaris');
      await pressRetry('search-partly-failed');
      await flushPromises();

      expect(document.activeElement).toBe(wrapper.get('nldd-search-field').element);
    });

    it('waits for every server, and leaves a reader who moved on alone', async () => {
      const slow = deferred();
      serve({ a: [mattermostDown(), page([hit('a1', 10)])], b: [mattermostDown(), slow.promise] });
      wrapper = mountPage();
      await submit(wrapper, 'notaris');
      await pressRetry('search-failed');
      await flushPromises();
      expect(document.activeElement).toBe(document.body);

      const filters = wrapper.get('[data-testid="search-filters-open"]').element as HTMLElement;
      filters.focus();
      slow.resolve(page([hit('b2', 20)]));
      await flushPromises();
      expect(shown(wrapper)).toEqual(['b2', 'a1']);
      expect(document.activeElement).toBe(filters);
    });
  });

  it('shows "no hits" beside the warning when the server that answered found nothing', async () => {
    serve({ a: [page([])], b: [mattermostDown()] });
    wrapper = mountPage();
    await submit(wrapper, 'notaris');

    expect(wrapper.find('[data-testid="search-partly-failed"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="search-no-hits"]').exists()).toBe(true);
  });
});

describe('Zoeken: what a search can come back with', () => {
  it('explains whole-word matching when nothing was found', async () => {
    serve({ a: [page([])], b: [page([])] });
    wrapper = mountPage();
    await submit(wrapper, 'notaris');

    const empty = banner(wrapper, 'search-no-hits');
    expect(empty.element.tagName).toBe('NLDD-INLINE-DIALOG');
    expect(empty.attributes('text')).toBe('Geen berichten gevonden');
    expect(empty.attributes('supporting-text')).toBe(
      'Mattermost zoekt op hele woorden. Met notar* vind je elk woord dat zo begint.',
    );
    expect(count(wrapper)).toBe('Geen treffers');
    expect(wrapper.find('[data-testid="search-end"]').exists()).toBe(false);
    expect(wrapper.find('[data-testid="search-older"]').exists()).toBe(false);
  });

  it('warns that Mattermost does not seem to search, instead of saying nothing was found', async () => {
    serve({ a: [page([], { search_unavailable: true })] });
    wrapper = mountPage({ accounts: [A] });
    await submit(wrapper, 'notaris');

    const warning = banner(wrapper, 'search-unavailable');
    expect(warning.attributes('variant')).toBe('warning');
    expect(warning.attributes('text')).toBe('Mattermost lijkt nu niet te zoeken.');
    expect(warning.attributes('supporting-text')).toBe(
      'De server geeft niets terug, ook niet op een zoekopdracht zonder zoekwoorden. Probeer het later opnieuw.',
    );
    expect(wrapper.find('[data-testid="search-no-hits"]').exists()).toBe(false);
    expect(count(wrapper)).toBe('');
  });

  it('names the server that does not search when another one does', async () => {
    serve({ a: [page([hit('a1', 10)])], b: [page([], { search_unavailable: true })] });
    wrapper = mountPage();
    await submit(wrapper, 'notaris');

    expect(banner(wrapper, 'search-unavailable').attributes('text')).toBe(
      'Mattermost lijkt nu niet te zoeken op Gemeente.',
    );
    expect(shown(wrapper)).toEqual(['a1']);
    expect(wrapper.find('[data-testid="search-end"]').exists()).toBe(false);
  });

  it('notes that one day held more hits than Mattermost gives, and claims no complete list', async () => {
    serve({ a: [page([hit('a1', 10)], { skipped_rest_of_day: true })], b: [page([])] });
    wrapper = mountPage();
    await submit(wrapper, 'notaris');

    const note = banner(wrapper, 'search-rest-of-day');
    expect(note.attributes('variant')).toBe('neutral');
    expect(note.attributes('text')).toBe('Eén dag heeft meer treffers dan Mattermost in één keer geeft.');
    expect(note.attributes('supporting-text')).toContain('Verfijn je zoekopdracht voor die dag');
    expect(wrapper.find('[data-testid="search-end"]').exists()).toBe(false);
  });

  describe('older hits', () => {
    it('offers them while a server holds more, and says when there are no more', async () => {
      const older = deferred();
      serve({
        a: [page([hit('a3', 30), hit('a2', 20)], { older_cursor: at(15) }), older.promise],
        b: [page([hit('b1', 25)])],
      });
      wrapper = mountPage();
      await submit(wrapper, 'notaris');

      expect(shown(wrapper)).toEqual(['a3', 'b1', 'a2']);
      expect(count(wrapper)).toBe('3 treffers, er kunnen oudere zijn');
      expect(wrapper.find('[data-testid="search-end"]').exists()).toBe(false);
      const button = () => wrapper!.get('[data-testid="search-older"]');
      expect(button().attributes('text')).toBe('Toon oudere treffers');

      ask.mockClear();
      await button().trigger('click');
      expect(button().attributes('text')).toBe('Oudere treffers laden...');
      // The list stays while the older page loads.
      expect(shown(wrapper)).toEqual(['a3', 'b1', 'a2']);
      expect(ask).toHaveBeenCalledTimes(1);
      expect(ask.mock.calls[0][0]).toBe('a');
      expect(ask.mock.calls[0][2]).toMatchObject({ olderThan: at(15) });

      older.resolve(page([hit('a1', 10)]));
      await flushPromises();
      expect(shown(wrapper)).toEqual(['a3', 'b1', 'a2', 'a1']);
      expect(wrapper.find('[data-testid="search-older"]').exists()).toBe(false);
      expect(wrapper.get('[data-testid="search-end"]').text()).toBe('Dit zijn alle treffers.');
      expect(count(wrapper)).toBe('4 treffers');
    });

    it('moves focus to the first hit the older page brought', async () => {
      serve({
        a: [page([hit('a3', 30)], { older_cursor: at(15) }), page([hit('a1', 10)], { older_cursor: at(5) })],
        b: [page([])],
      });
      wrapper = mountPage();
      await submit(wrapper, 'notaris');

      const button = wrapper.get('[data-testid="search-older"]');
      (button.element as HTMLElement).focus();
      await button.trigger('click');
      await flushPromises();

      expect(shown(wrapper)).toEqual(['a3', 'a1']);
      expect(document.activeElement?.getAttribute('data-post')).toBe('a1');
      // Still more to load: the button stays.
      expect(wrapper.find('[data-testid="search-older"]').exists()).toBe(true);
    });

    it('moves focus to the closing line when the last page brought nothing', async () => {
      serve({ a: [page([hit('a3', 30)], { older_cursor: at(15) }), page([])], b: [page([])] });
      wrapper = mountPage();
      await submit(wrapper, 'notaris');

      const button = wrapper.get('[data-testid="search-older"]');
      (button.element as HTMLElement).focus();
      await button.trigger('click');
      await flushPromises();

      expect(document.activeElement).toBe(wrapper.get('[data-testid="search-end"]').element);
    });

    it('moves focus to the last hit when nothing came and no closing line is shown', async () => {
      serve({
        a: [
          page([hit('a3', 30), hit('a2', 20)], { older_cursor: at(15) }),
          page([], { skipped_rest_of_day: true }),
        ],
        b: [page([])],
      });
      wrapper = mountPage();
      await submit(wrapper, 'notaris');

      const button = wrapper.get('[data-testid="search-older"]');
      (button.element as HTMLElement).focus();
      await button.trigger('click');
      await flushPromises();

      expect(wrapper.find('[data-testid="search-older"]').exists()).toBe(false);
      expect(wrapper.find('[data-testid="search-end"]').exists()).toBe(false);
      expect(document.activeElement?.getAttribute('data-post')).toBe('a2');
    });

    it('leaves focus alone when the reader moved on while the page loaded', async () => {
      const older = deferred();
      serve({ a: [page([hit('a3', 30)], { older_cursor: at(15) }), older.promise], b: [page([])] });
      wrapper = mountPage();
      await submit(wrapper, 'notaris');

      const button = wrapper.get('[data-testid="search-older"]');
      (button.element as HTMLElement).focus();
      await button.trigger('click');
      const field = wrapper.get('nldd-search-field').element as HTMLElement;
      field.focus();
      older.resolve(page([hit('a1', 10)]));
      await flushPromises();

      expect(document.activeElement).toBe(field);
    });

    it('keeps the button when a press brought no new hit but more may follow', async () => {
      serve({
        a: [page([hit('a3', 30)], { older_cursor: at(15) }), page([], { older_cursor: at(5) })],
        b: [page([])],
      });
      wrapper = mountPage();
      await submit(wrapper, 'notaris');
      await wrapper.get('[data-testid="search-older"]').trigger('click');
      await flushPromises();

      expect(shown(wrapper)).toEqual(['a3']);
      expect(wrapper.get('[data-testid="search-older"]').attributes('text')).toBe('Toon oudere treffers');
      expect(wrapper.find('[data-testid="search-end"]').exists()).toBe(false);
    });

    it('says that a press brought no new hit, until the next load starts', async () => {
      const next = deferred();
      serve({
        a: [
          page([hit('a3', 30)], { older_cursor: at(15) }),
          page([], { older_cursor: at(5) }),
          next.promise,
          page([hit('a9', 90)], { older_cursor: at(80) }),
        ],
        b: [page([]), page([])],
      });
      wrapper = mountPage();
      await submit(wrapper, 'notaris');
      expect(count(wrapper)).toBe('1 treffer, er kunnen oudere zijn');

      const press = () => wrapper!.get('[data-testid="search-older"]').trigger('click');
      await press();
      await flushPromises();
      expect(count(wrapper)).toBe('Geen nieuwe treffers, er kunnen oudere zijn');

      await press();
      expect(count(wrapper)).toBe('1 treffer, er kunnen oudere zijn');
      // A second press while the page loads asks nothing, so it says nothing either.
      await press();
      await flushPromises();
      expect(count(wrapper)).toBe('1 treffer, er kunnen oudere zijn');

      next.resolve(page([], { older_cursor: at(2) }));
      await flushPromises();
      expect(count(wrapper)).toBe('Geen nieuwe treffers, er kunnen oudere zijn');

      await submit(wrapper, 'iets anders');
      expect(count(wrapper)).toBe('1 treffer, er kunnen oudere zijn');
    });

    it('leaves a failed older page to its own alert', async () => {
      serve({
        a: [page([hit('a3', 30)], { older_cursor: at(15) }), new ApiError(502, null, 'x')],
        b: [page([])],
      });
      wrapper = mountPage();
      await submit(wrapper, 'notaris');
      await wrapper.get('[data-testid="search-older"]').trigger('click');
      await flushPromises();

      expect(wrapper.find('[data-testid="search-older-failed"]').exists()).toBe(true);
      expect(count(wrapper)).toBe('1 treffer, er kunnen oudere zijn');
    });

    it('says nothing of an older page that a new search overtook', async () => {
      const older = deferred();
      serve({
        a: [
          page([hit('a3', 30)], { older_cursor: at(15) }),
          older.promise,
          page([hit('a9', 90)], { older_cursor: at(80) }),
        ],
        b: [page([]), page([])],
      });
      wrapper = mountPage();
      await submit(wrapper, 'notaris');
      await wrapper.get('[data-testid="search-older"]').trigger('click');
      await submit(wrapper, 'iets anders');
      older.resolve(page([]));
      await flushPromises();

      expect(shown(wrapper)).toEqual(['a9']);
      expect(count(wrapper)).toBe('1 treffer, er kunnen oudere zijn');
    });

    it('says so when no hit is in yet but older messages were not searched', async () => {
      serve({ a: [page([], { older_cursor: at(15) })], b: [page([])] });
      wrapper = mountPage();
      await submit(wrapper, 'notaris');

      expect(wrapper.get('[data-testid="search-none-yet"]').text()).toBe(
        'Nog geen treffers. Oudere berichten zijn nog niet doorzocht.',
      );
      expect(count(wrapper)).toBe('Nog geen treffers, er kunnen oudere zijn');
      expect(wrapper.find('[data-testid="search-no-hits"]').exists()).toBe(false);
      expect(wrapper.find('[data-testid="search-older"]').exists()).toBe(true);
    });

    it('says when an older page failed, keeps what is shown, and tries again on the next press', async () => {
      serve({
        a: [
          page([hit('a3', 30)], { older_cursor: at(15) }),
          new ApiError(502, { detail: 'Mattermost kon niet zoeken.' }, 'x'),
          page([hit('a1', 10)]),
        ],
        b: [page([])],
      });
      wrapper = mountPage();
      await submit(wrapper, 'notaris');
      expect(wrapper.find('[data-testid="search-older-failed"]').exists()).toBe(false);

      await wrapper.get('[data-testid="search-older"]').trigger('click');
      await flushPromises();

      const alert = wrapper.get('[data-testid="search-older-failed"]');
      expect(alert.attributes('role')).toBe('alert');
      expect(alert.text()).toBe('Oudere treffers laden is mislukt. Mattermost kon niet zoeken.');
      expect(shown(wrapper)).toEqual(['a3']);
      expect(wrapper.find('[data-testid="search-failed"]').exists()).toBe(false);

      await wrapper.get('[data-testid="search-older"]').trigger('click');
      await flushPromises();
      expect(wrapper.find('[data-testid="search-older-failed"]').exists()).toBe(false);
      expect(shown(wrapper)).toEqual(['a3', 'a1']);
    });
  });

  describe('other word forms', () => {
    const form = (id: string, minute: number) => ({ ...hit(id, minute), exact: false });
    const forms = (w: Page) => w.find('[data-testid="search-also-found"]');
    const best = (w: Page) => w.find('nldd-switch-field[label="Beste eerst"]');
    // On the switch itself: it carries the listener.
    async function setBest(w: Page, checked: boolean) {
      best(w).element.dispatchEvent(new CustomEvent('change', { detail: { checked } }));
      await nextTick();
    }

    it('names the forms the hits were found on, outside the live region', async () => {
      serve({
        a: [page([form('a1', 10)], { also_found: ['afspraken', 'notarissen'] })],
        b: [page([form('b2', 20)], { also_found: ['notarissen', 'reünies'] })],
      });
      wrapper = mountPage();
      await submit(wrapper, 'afspraak');

      expect(forms(wrapper).text()).toBe('Ook gevonden op: afspraken, notarissen, reünies.');
      expect(forms(wrapper).element.closest('[role="status"]')).toBeNull();
      expect(count(wrapper)).toBe('2 treffers');
    });

    it('says nothing of forms when there are none, or while a server is still busy', async () => {
      const slow = deferred();
      serve({
        a: [page([hit('a1', 10)]), page([form('a1', 10)], { also_found: ['afspraken'] })],
        b: [page([]), slow.promise],
      });
      wrapper = mountPage();
      await submit(wrapper, 'afspraak');
      expect(forms(wrapper).exists()).toBe(false);
      await submit(wrapper, 'afspraken');
      expect(forms(wrapper).exists()).toBe(false);
      slow.resolve(page([]));
      await flushPromises();
      expect(forms(wrapper).exists()).toBe(true);
    });

    it('says nothing of forms while every hit they brought is held back', async () => {
      serve({
        a: [page([], { older_cursor: at(50) })],
        b: [page([form('b2', 20)], { also_found: ['notarissen'] })],
      });
      wrapper = mountPage();
      await submit(wrapper, 'notaris');

      expect(shown(wrapper)).toEqual([]);
      expect(wrapper.find('[data-testid="search-none-yet"]').exists()).toBe(true);
      expect(forms(wrapper).exists()).toBe(false);
    });

    it('offers "Beste eerst" only with hits of both kinds', async () => {
      serve({ a: [page([hit('a1', 10)]), page([form('a1', 10)]), page([hit('a1', 10)])], b: [page([]), page([]), page([form('b2', 20)])] });
      wrapper = mountPage();
      await submit(wrapper, 'x');
      expect(best(wrapper).exists()).toBe(false);
      await submit(wrapper, 'y');
      expect(best(wrapper).exists()).toBe(false);
      await submit(wrapper, 'z');
      expect(best(wrapper).exists()).toBe(true);
      expect(best(wrapper).attributes('checked')).toBeUndefined();
    });

    it('puts the hits with the typed words first, asks nothing, and changes only the order', async () => {
      serve({
        a: [page([form('a3', 30), hit('a1', 10)]), page([form('a3', 30), hit('a1', 10)])],
        b: [page([hit('b2', 20)]), page([hit('b2', 20)])],
      });
      wrapper = mountPage();
      await submit(wrapper, 'x');
      const before = count(wrapper);

      await setBest(wrapper, true);
      expect(best(wrapper).attributes('checked')).toBe('true');
      expect(shown(wrapper)).toEqual(['b2', 'a1', 'a3']);
      expect(count(wrapper)).toBe(before);
      expect(ask).toHaveBeenCalledTimes(2);
      await setBest(wrapper, false);
      expect(shown(wrapper)).toEqual(['a3', 'b2', 'a1']);

      await setBest(wrapper, true);
      await submit(wrapper, 'y');
      expect(best(wrapper).attributes('checked')).toBeUndefined();
      expect(shown(wrapper)).toEqual(['a3', 'b2', 'a1']);
    });

    it.each([
      ['in the first part', [hit('a2', 20), form('a1', 10)], ['a3', 'a2', 'a4', 'a1'], 'a2'],
      ['in the second part', [form('a2', 20), form('a1', 10)], ['a3', 'a4', 'a2', 'a1'], 'a2'],
    ])('with "Beste eerst" on, moves focus to the first hit an older page brought: %s', async (_where, older, order, focused) => {
      serve({
        a: [page([form('a4', 40), hit('a3', 30)], { older_cursor: at(25) }), page(older)],
        b: [page([])],
      });
      wrapper = mountPage();
      await submit(wrapper, 'x');
      await setBest(wrapper, true);

      const button = wrapper.get('[data-testid="search-older"]');
      (button.element as HTMLElement).focus();
      await button.trigger('click');
      await flushPromises();

      expect(shown(wrapper)).toEqual(order);
      expect(document.activeElement?.getAttribute('data-post')).toBe(focused);
      expect(count(wrapper)).toBe('4 treffers');
    });

    it('shows "Precies wat ik typ" as a filter, and searches again without it', async () => {
      serve({ a: [page([]), page([])], b: [page([]), page([])] });
      wrapper = mountPage();
      await emitOnField(wrapper, 'input', 'afspraak');
      sheet(wrapper).vm.$emit('update:filters', { ...EMPTY_FILTERS, exactWords: true });
      await flushPromises();
      expect(tokenTexts(wrapper)).toEqual(['Precies wat ik typ']);

      wrapper.get('nldd-token').element.dispatchEvent(new CustomEvent('dismiss'));
      await flushPromises();
      expect(wrapper.find('nldd-token').exists()).toBe(false);
      expect(ask.mock.calls.map(([, query]) => query.filters.exact_words)).toEqual([true, true, false, false]);
    });
  });

  it('keeps hits with the same post id on two servers apart', async () => {
    serve({ a: [page([hit('same', 10)])], b: [page([hit('same', 20)])] });
    wrapper = mountPage();
    await submit(wrapper, 'notaris');

    const both = wrapper.findAllComponents({ name: 'SearchHit' });
    expect(both.map((c) => c.props('hit').accountId)).toEqual(['b', 'a']);
    // Vue only compares keys once the list is patched, so equal ones go unseen here.
    expect(new Set(both.map((c) => c.vm.$.vnode.key)).size).toBe(2);
  });
});
