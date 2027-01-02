import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick, ref, type Ref } from 'vue';
import { createMemoryHistory, createRouter } from 'vue-router';

import type { AccountTarget } from '../../api/mmCompose';
import type { Card, Draft, ScheduledPost } from '../../types/api';

const { api } = vi.hoisted(() => ({
  api: { useNotedCards: vi.fn(), useDrafts: vi.fn(), useScheduledPosts: vi.fn() },
}));

vi.mock('../../api/hooks', () => ({ useNotedCards: api.useNotedCards }));
vi.mock('../../api/outgoingPosts', () => ({
  useDrafts: api.useDrafts,
  useScheduledPosts: api.useScheduledPosts,
}));

import {
  _resetPendingDraftsForTests,
  lockPendingDraft,
  markDraftDiscarding,
  unlockPendingDraft,
} from '../../lib/pendingDrafts';
import OwnMatches from './OwnMatches.vue';

const at = (minute: number) => new Date(Date.parse('2026-12-01T09:00:00Z') + minute * 60_000).toISOString();

function note(id: string, notes: string | null, minute = 0, channelName = 'algemeen', more: Partial<Card> = {}): Card {
  return {
    id,
    account_id: 'a1',
    source: 'mattermost',
    source_data: { post_id: 'p', channel_id: 'c', channel_name: channelName, permalink: '', thread_root_id: null },
    notes,
    updated_at: at(minute),
    ...more,
  } as Card;
}
function target(accountId: string, channel_id: string, more: Partial<AccountTarget>): AccountTarget {
  return { accountId, channel_id, kind: 'channel', display_name: '', ...more } as AccountTarget;
}
function draft(id: string, content: string, minute = 0, more: Partial<Draft> = {}): Draft {
  return { id, card_id: null, content, files: [], updated_at: at(minute), ...more };
}
function post(id: string, content: string, minute = 0, more: Partial<ScheduledPost> = {}): ScheduledPost {
  return { id, card_id: null, content, state: 'scheduled', updated_at: at(minute), ...more } as ScheduledPost;
}

interface List<T> {
  data: Ref<{ items: T[] } | undefined>;
  isError: Ref<boolean>;
}
const list = <T>(items?: T[], failed = false): List<T> => ({
  data: ref(items && { items }) as List<T>['data'],
  isError: ref(failed),
});

let notes: List<Card>;
let drafts: List<Draft>;
let posts: List<ScheduledPost>;
let wrapper: ReturnType<typeof mountOwn>;

const component = { template: '<i />' };
const router = createRouter({
  history: createMemoryHistory(),
  routes: [
    { path: '/', component },
    { path: '/zoeken/:cardId', name: 'search-message', component },
    { path: '/concept-berichten', name: 'drafts', component },
    { path: '/uitgaande-post/:category', name: 'outbox-category', component },
  ],
});

function mountOwn(query: string, targets: AccountTarget[] = []) {
  wrapper = mount(OwnMatches, { props: { query, targets }, attachTo: document.body, global: { plugins: [router] } });
  return wrapper;
}

const section = () => wrapper.find('[data-testid="own-matches"]');
const rows = () => wrapper.findAll<HTMLElement>('nldd-list > nldd-list-item');
const cells = (name: string) => rows().map((r) => r.find('nldd-text-cell').attributes(name));
const texts = () => rows().map((r) => r.find('nldd-text-cell > p').text());
const status = () => wrapper.find('[data-testid="own-matches-status"]');
const incomplete = () => wrapper.find('[data-testid="own-matches-incomplete"]');

// On the row itself: it carries the listener.
function click(row: Element, init: MouseEventInit = {}) {
  const event = new MouseEvent('click', { bubbles: true, cancelable: true, ...init });
  row.dispatchEvent(event);
  return event;
}

beforeEach(() => {
  vi.clearAllMocks();
  _resetPendingDraftsForTests();
  notes = list<Card>([]);
  drafts = list<Draft>([]);
  posts = list<ScheduledPost>([]);
  api.useNotedCards.mockImplementation(() => notes);
  api.useDrafts.mockImplementation(() => drafts);
  api.useScheduledPosts.mockImplementation(() => posts);
});
afterEach(() => wrapper.unmount());

describe('OwnMatches', () => {
  it('lists notes, concepts and unsent posts together, last changed first', () => {
    notes.data.value = { items: [note('n1', 'Bel de\nnotaris', 1), note('n2', 'Iets anders')] };
    drafts.data.value = { items: [draft('d1', 'Beste notaris', 3)] };
    posts.data.value = { items: [post('p1', 'Notaris, dank', 2, { state: 'failed' })] };
    mountOwn('notaris');

    expect(api.useScheduledPosts).toHaveBeenCalledWith('all');
    expect(section().find('nldd-title').attributes('size')).toBe('display-5');
    expect(section().find('h2').text()).toBe('In Waggle');
    expect(section().find('nldd-list').attributes('accessible-label')).toBe('In Waggle');
    expect(texts()).toEqual(['Beste notaris', 'Notaris, dank', 'Bel de notaris']);
    expect(rows().map((r) => r.findAll('nldd-icon-cell').map((i) => i.attributes('icon')))).toEqual([
      ['file-text', 'chevron-right'],
      ['paper-plane', 'chevron-right'],
      ['file-text-pencil', 'chevron-right'],
    ]);
  });

  it('shows the stars of Markdown as they were typed', () => {
    notes.data.value = { items: [note('n1', 'De notaris **vandaag** bellen, f(**kwargs)')] };
    mountOwn('notaris');
    expect(texts()).toEqual(['De notaris **vandaag** bellen, f(**kwargs)']);
    // NLDD draws "**" in the `text` of a cell as bold.
    expect(cells('text')).toEqual([undefined]);
  });

  it.each(['', 'n', '-notaris', 'notaris in:algemeen', 'begroting'])('draws no group for %j', (query) => {
    notes.data.value = { items: [note('n1', 'notaris')] };
    mountOwn(query);
    expect(section().exists()).toBe(false);
    expect(wrapper.find('nldd-list').exists()).toBe(false);
    expect(status().text()).toBe('');
  });

  it('says what a note belongs to, and leaves out the internal name of a conversation', () => {
    const id = 'a'.repeat(26);
    notes.data.value = {
      items: [
        note('n1', 'notaris', 5, 'algemeen'),
        note('n2', 'notaris', 4, ''),
        note('n3', 'notaris', 3, `${id}__${id}`),
        note('n4', 'notaris', 2, '0123456789abcdef0123456789abcdef01234567'),
      ],
    };
    mountOwn('notaris');
    expect(cells('supporting-text')).toEqual([
      'Notitie bij een bericht uit algemeen', 'Notitie', 'Notitie', 'Notitie',
    ]);
  });

  it('names the channel or conversation of a note as the page knows it', () => {
    const inChannel = (channel_id: string, account_id: string | null = 'a1') =>
      ({ account_id, source_data: { channel_id, channel_name: 'algemeen-overleg' } }) as Partial<Card>;
    notes.data.value = {
      items: [
        note('n1', 'notaris', 4, '', inChannel('c1')),
        note('n2', 'notaris', 3, '', inChannel('c2')),
        note('n3', 'notaris', 2, '', inChannel('c1', 'a2')),
        note('n4', 'notaris', 1, '', inChannel('c1', null)),
      ],
    };
    mountOwn('notaris', [
      target('a1', 'c1', { display_name: 'Algemeen overleg' }),
      target('a1', 'c2', { kind: 'conversation', display_name: 'Noor Bakker' }),
    ]);
    expect(cells('supporting-text')).toEqual([
      'Notitie bij een bericht uit Algemeen overleg',
      'Notitie bij een bericht uit het gesprek met Noor Bakker',
      // The same channel id on another server is another channel.
      'Notitie bij een bericht uit algemeen-overleg',
      'Notitie bij een bericht uit algemeen-overleg',
    ]);
  });

  it('names no conversation by the stand-in the backend gives one without a name', () => {
    const inChannel = (channel_id: string) =>
      ({ source_data: { channel_id, channel_name: '' } }) as Partial<Card>;
    notes.data.value = {
      items: [note('n1', 'notaris', 2, '', inChannel('c1')), note('n2', 'notaris', 1, '', inChannel('c2'))],
    };
    mountOwn('notaris', [
      target('a1', 'c1', { kind: 'conversation', display_name: 'Direct bericht' }),
      target('a1', 'c2', { kind: 'conversation', display_name: 'Groepsgesprek' }),
    ]);
    expect(cells('supporting-text')).toEqual(['Notitie', 'Notitie']);
  });

  it('says who a concept is for, when that is known', () => {
    drafts.data.value = {
      items: [
        draft('d1', 'notaris', 3, { channel_display_name: 'Team Één' }),
        draft('d2', 'notaris', 2, { channel_display_name: null, dm_display_name: 'Noor Bakker' }),
        draft('d3', 'notaris', 1),
      ],
    };
    mountOwn('notaris');
    expect(cells('supporting-text')).toEqual(['Concept voor Team Één', 'Concept voor Noor Bakker', 'Concept']);
  });

  it('names the state of a post in the words of its state tag', () => {
    posts.data.value = {
      items: [
        post('p1', 'notaris', 4, { state: 'scheduled', channel_display_name: 'algemeen' }),
        post('p2', 'notaris', 3, { state: 'failed', channel_display_name: 'Noor Bakker' }),
        post('p3', 'notaris', 2, { state: 'cancelled' }),
        post('p4', 'notaris', 1, { state: 'sending' }),
        post('p5', 'notaris', 0, { state: 'cancelled', cancellation_reason: 'thread_changed' }),
      ],
    };
    mountOwn('notaris');
    expect(cells('supporting-text')).toEqual([
      'Ingepland voor algemeen', 'Mislukt voor Noor Bakker', 'Afgebroken', 'Wordt verzonden',
      'Tegengehouden',
    ]);
  });

  it('leaves out a concept that is being sent or thrown away, as Concepten does', async () => {
    drafts.data.value = { items: [draft('d1', 'notaris een', 3), draft('d2', 'notaris twee', 2)] };
    lockPendingDraft('d1');
    markDraftDiscarding('nm:d2');
    mountOwn('notaris');
    expect(section().exists()).toBe(false);

    unlockPendingDraft('d1');
    await nextTick();
    expect(texts()).toEqual(['notaris een']);
  });

  it.each([
    ['a note', '/zoeken/n1', () => (notes.data.value = { items: [note('n1', 'notaris')] })],
    ['a concept', '/concept-berichten?bericht=d1', () => (drafts.data.value = { items: [draft('d1', 'notaris')] })],
    ['a post', '/uitgaande-post/mislukt?bericht=p1', () => (posts.data.value = { items: [post('p1', 'notaris', 0, { state: 'failed' })] })],
  ])('leads from %s to its own place, and leaves a new-tab click to the link', async (_, href, fill) => {
    await router.push('/');
    fill();
    mountOwn('notaris');
    const row = rows()[0];
    expect(row.attributes('href')).toBe(href);

    expect(click(row.element, { metaKey: true }).defaultPrevented).toBe(false);
    await flushPromises();
    expect(router.currentRoute.value.fullPath).toBe('/');
    expect(click(row.element).defaultPrevented).toBe(true);
    await flushPromises();
    expect(router.currentRoute.value.fullPath).toBe(href);
  });

  describe('when a list changes', () => {
    const second = (notes: string) => note('n2', notes, 9);
    beforeEach(() => {
      notes.data.value = { items: [note('n1', 'notaris een', 2), note('n2', 'notaris twee', 1)] };
      mountOwn('notaris');
    });

    async function change(items: Card[]) {
      notes.data.value = { items };
      await flushPromises();
    }

    it('keeps focus on the row that had it, where that goes', async () => {
      rows()[1].element.focus();
      await change([note('n1', 'notaris een', 2), second('notaris nu drie')]);
      expect(texts()).toEqual(['notaris nu drie', 'notaris een']);
      expect(document.activeElement).toBe(rows()[0].element);
    });

    it('moves focus to the first row when its own row went, and to the page when all did', async () => {
      rows()[1].element.focus();
      await change([note('n1', 'notaris een', 2), second('gebeld')]);
      expect(document.activeElement).toBe(rows()[0].element);
      expect(wrapper.emitted('focusLost')).toBeUndefined();

      await change([]);
      expect(wrapper.emitted('focusLost')).toHaveLength(1);
    });

    it('leaves focus alone when it is elsewhere', async () => {
      const focus = vi.spyOn(HTMLElement.prototype, 'focus');
      await change([note('n1', 'notaris twee')]);
      expect(focus).not.toHaveBeenCalled();
      focus.mockRestore();
    });
  });

  describe('when a list does not load', () => {
    const LINE = 'Niet alles in Waggle is doorzocht. Laad de pagina opnieuw.';

    it('says so and keeps the rows of the others', () => {
      notes.data.value = { items: [note('n1', 'notaris')] };
      drafts = list<Draft>(undefined, true);
      mountOwn('notaris');
      expect(texts()).toEqual(['notaris']);
      expect(incomplete().text()).toBe(LINE);
      expect(incomplete().attributes('role')).toBe('alert');
    });

    it('says so without a match as well, and nothing while there is nothing to match', async () => {
      posts = list<ScheduledPost>(undefined, true);
      mountOwn('n');
      expect(incomplete().exists()).toBe(false);
      await wrapper.setProps({ query: 'notaris' });
      expect(section().exists()).toBe(false);
      expect(incomplete().text()).toBe(LINE);
    });

    it('says nothing while a list loads, or when only a refresh failed', () => {
      notes = list<Card>();
      drafts = list<Draft>([draft('d1', 'notaris')], true);
      mountOwn('notaris');
      expect(texts()).toEqual(['notaris']);
      expect(incomplete().exists()).toBe(false);
    });
  });

  it('focuses its first row when asked, and says whether there was one', async () => {
    drafts.data.value = { items: [draft('d1', 'notaris een', 2), draft('d2', 'notaris twee', 1)] };
    mountOwn('notaris');
    const focus = vi.spyOn(HTMLElement.prototype, 'focus');
    expect(wrapper.vm.focusFirst()).toBe(true);
    expect(focus.mock.contexts).toEqual([rows()[0].element]);
    await wrapper.setProps({ query: 'begroting' });
    expect(wrapper.vm.focusFirst()).toBe(false);
    focus.mockRestore();
  });

  it('tells a screen reader the count after a pause in the typing', async () => {
    vi.useFakeTimers();
    try {
      drafts.data.value = { items: [draft('d1', 'notaris'), draft('d2', 'notarissen')] };
      mountOwn('');
      const region = status().element;
      expect(status().attributes('role')).toBe('status');
      expect(status().classes()).toContain('visually-hidden');

      await wrapper.setProps({ query: 'notaris' });
      vi.advanceTimersByTime(599);
      await nextTick();
      expect(status().text()).toBe('');
      vi.advanceTimersByTime(1);
      await nextTick();
      expect(status().text()).toBe('2 treffers in Waggle');

      await wrapper.setProps({ query: 'notarissen' });
      vi.advanceTimersByTime(600);
      await nextTick();
      expect(status().text()).toBe('1 treffer in Waggle');

      await wrapper.setProps({ query: '' });
      expect(status().text()).toBe('');
      expect(status().element).toBe(region);
    } finally {
      vi.useRealTimers();
    }
  });

  describe('with more matches than fit', () => {
    beforeEach(() => {
      drafts.data.value = {
        items: Array.from({ length: 40 }, (_, i) => draft(`d${i}`, `notaris ${i}`, 100 - i)),
      };
    });

    it('shows ten, then twenty more with focus on the first new row', async () => {
      mountOwn('notaris');
      expect(rows()).toHaveLength(10);
      const more = () => wrapper.find('nldd-button');
      expect(more().attributes()).toMatchObject({
        appearance: 'secondary', text: 'Toon meer', 'accessible-label': 'Toon meer uit Waggle',
      });

      const focus = vi.spyOn(HTMLElement.prototype, 'focus');
      await more().trigger('click');
      await nextTick();
      expect(rows()).toHaveLength(30);
      expect(focus.mock.contexts).toEqual([rows()[10].element]);
      focus.mockRestore();

      await more().trigger('click');
      expect(rows()).toHaveLength(40);
      expect(more().exists()).toBe(false);
    });

    it('moves focus to the last row when a refresh takes "Toon meer" away under it', async () => {
      drafts.data.value = { items: drafts.data.value!.items.slice(0, 11) };
      mountOwn('notaris');
      const more = wrapper.find<HTMLElement>('nldd-button');
      more.element.focus();
      expect(document.activeElement).toBe(more.element);

      drafts.data.value = { items: drafts.data.value!.items.slice(0, 10) };
      await flushPromises();
      expect(wrapper.find('nldd-button').exists()).toBe(false);
      expect(document.activeElement).toBe(rows()[9].element);
      expect(wrapper.emitted('focusLost')).toBeUndefined();
    });

    it('goes back to ten when the query changes', async () => {
      mountOwn('notaris');
      await wrapper.find('nldd-button').trigger('click');
      expect(rows()).toHaveLength(30);
      await wrapper.setProps({ query: 'notari' });
      expect(rows()).toHaveLength(10);
    });
  });
});
