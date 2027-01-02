import { h, ref, type VNode } from 'vue';
import { mount } from '@vue/test-utils';
import { afterEach, describe, it, expect, vi, beforeEach } from 'vitest';

import CardListView from './CardListView.vue';
import { nogTeDoenCardListConfig, readingListCardListConfig, sectionBySlug } from './cardListConfig';
import type { CardContentLookup } from '../../api/cardContent';
import type { Card } from '../../types/api';

vi.mock('../../api/hooks', () => ({
  usePatchCard: vi.fn(() => ({ mutate: vi.fn(), isPending: ref(false) })),
}));

vi.mock('../../api/outgoingPosts', () => ({
  useScheduledPosts: vi.fn(() => ({ data: ref(null) })),
}));

vi.mock('../../composables/useCardKeyboardNav', () => ({
  useCardKeyboardNav: vi.fn(() => ({ updateGetGroups: vi.fn() })),
}));

vi.mock('../../composables/useSectionReorder', () => ({
  useSectionReorder: vi.fn(() => vi.fn()),
}));

vi.mock('../sections/SortableSection.vue', () => ({
  default: {
    name: 'SortableSection',
    props: ['label', 'cardIds', 'hiddenIds', 'renderItem', 'emptyText'],
    setup(p: { cardIds: string[]; renderItem: (id: string, pos: number, size: number) => unknown }) {
      return () => h('div', p.cardIds.map((id, i) => p.renderItem(id, i, p.cardIds.length) as VNode));
    },
  },
}));

vi.mock('./CardRow.vue', () => ({
  default: {
    name: 'CardRow',
    props: ['card', 'config', 'content', 'onOpen', 'posInSet', 'setSize', 'hideStateTag', 'actionsHintActive', 'rowHintActive'],
    emits: ['actionsHintClose', 'rowHintClose'],
    template: '<div />',
  },
}));

vi.mock('../scheduling/ProblemsSection.vue', () => ({
  default: { name: 'ProblemsSection', template: '<div />' },
}));

vi.mock('./SearchRow.vue', () => ({
  default: { name: 'SearchRow', props: ['value', 'onChange', 'placeholder', 'label'], template: '<div />' },
}));

// Settled content lookup: this suite is about the category and hints, not about
// what a row does while its message is in flight.
const lookup: CardContentLookup = {
  content: () => undefined,
  isMissing: () => false,
  isLoading: false,
  isError: false,
  isPaused: false,
  refetch: () => {},
};

function makeCard(overrides: Partial<Card> = {}): Card {
  return {
    id: 'c1',
    account_id: null,
    source: 'mattermost',
    source_id: 'post-1',
    track: 'todo',
    position: 100,
    // started_at set -> partitionTodoSections puts it in doe-nu (the first one)
    started_at: '2026-01-01T00:00:00Z',
    completed_at: null,
    bubble_up_at: null,
    is_bubbled: false,
    viewed_at: null,
    cleanup_status: 'not_applicable',
    cleanup_attempts: 0,
    cleanup_last_error: null,
    cleanup_last_attempt_at: null,
    cleanup_scheduled_at: null,
    source_data: { post_id: 'post-1', channel_id: 'ch-1', channel_name: 'algemeen', permalink: '' },
    notes: '',
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

const DONE = '2026-01-02T00:00:00Z';
const todo = (slug: string) => sectionBySlug(nogTeDoenCardListConfig, slug);

function mountView(props: Record<string, unknown> = {}) {
  return mount(CardListView, {
    props: {
      cards: [makeCard()],
      config: nogTeDoenCardListConfig,
      category: todo('doe-nu'),
      content: lookup,
      ...props,
    },
  });
}
type View = ReturnType<typeof mountView>;
const section = (view: View) => view.getComponent({ name: 'SortableSection' });
const rows = (view: View) => view.findAllComponents({ name: 'CardRow' });
const row = (view: View, id: string) => rows(view).find((r) => r.props('card').id === id)!;

describe('CardListView', () => {
  const cards = [makeCard(), makeCard({ id: 'c2', completed_at: DONE })];

  it('shows the cards of its category, and goes along to another one', async () => {
    const view = mountView({ cards });
    expect(section(view).props()).toMatchObject({ label: 'Doe nu', cardIds: ['c1'] });
    await view.setProps({ category: todo('voltooid') });
    expect(section(view).props()).toMatchObject({
      label: 'Voltooid', cardIds: ['c2'], emptyText: 'Nog niks voltooid.',
    });
    expect(rows(view)).toHaveLength(1);
  });

  it('hides the row state tag in "Voltooid", whose label already says it', async () => {
    const view = mountView({ cards });
    expect(row(view, 'c1').props('hideStateTag')).toBe(false);
    await view.setProps({ category: todo('voltooid') });
    expect(row(view, 'c2').props('hideStateTag')).toBe(true);
  });

  it('shows what did not get sent on the first page only, which is where the menu leads', async () => {
    const view = mountView({ cards });
    expect(view.findComponent({ name: 'ProblemsSection' }).exists()).toBe(true);
    await view.setProps({ category: todo('backlog') });
    expect(view.findComponent({ name: 'ProblemsSection' }).exists()).toBe(false);
  });

  it('says that the whole list is empty, not just this part of it', () => {
    const view = mountView({
      cards: [],
      config: readingListCardListConfig,
      category: sectionBySlug(readingListCardListConfig, 'gelezen'),
    });
    expect(view.findComponent({ name: 'SortableSection' }).exists()).toBe(false);
    expect(view.get('nldd-inline-dialog').attributes('text')).toBe('Nog niks in je leeslijst');
  });

  it.each(['actionsHintActive', 'rowHintActive'])('has the tour point at the first card only (%s)', (hint) => {
    const view = mountView({
      cards: [makeCard({ id: 'second', position: 100 }), makeCard({ id: 'first', position: 200 })],
      [hint]: true,
    });
    expect(rows(view).map((r) => [r.props('card').id, r.props(hint as never)])).toEqual([
      ['first', true], ['second', false],
    ]);
  });
});

describe('CardListView search', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const cards = [
    makeCard({ id: 'hit', position: 200, notes: 'zoekwoord' }),
    makeCard({ id: 'miss', position: 100 }),
  ];
  const hidden = (view: View) => [...section(view).props('hiddenIds')];
  const type = (view: View, term: string) => view.getComponent({ name: 'SearchRow' }).props('onChange')(term);

  async function search(view: View, term: string) {
    type(view, term);
    await vi.advanceTimersByTimeAsync(150);
  }

  it('filters only once typing pauses, and clears at once', async () => {
    const view = mountView({ cards });
    type(view, 'zoek');
    await vi.advanceTimersByTimeAsync(100);
    type(view, 'zoekwoord');
    await vi.advanceTimersByTimeAsync(100);
    expect(hidden(view)).toEqual([]);
    await vi.advanceTimersByTimeAsync(50);
    expect(hidden(view)).toEqual(['miss']);

    type(view, '');
    await view.vm.$nextTick();
    expect(hidden(view)).toEqual([]);

    // Closing the field before a term lands must cancel it.
    type(view, 'zoekwoord');
    type(view, '');
    await vi.advanceTimersByTimeAsync(150);
    expect(hidden(view)).toEqual([]);
  });

  it('hides non-matching cards instead of unmounting them', async () => {
    const view = mountView({ cards });
    const miss = row(view, 'miss').vm;
    await search(view, 'zoekwoord');
    expect(section(view).props('cardIds')).toEqual(['hit', 'miss']);
    expect(hidden(view)).toEqual(['miss']);

    await search(view, '');
    expect(hidden(view)).toEqual([]);
    expect(row(view, 'miss').vm).toBe(miss);
  });

  it('searches in the category, and says so', async () => {
    const view = mountView({ cards: [...cards, makeCard({ id: 'done', completed_at: DONE })], category: todo('voltooid') });
    expect(view.getComponent({ name: 'SearchRow' }).props()).toMatchObject({
      placeholder: 'Zoek in "Voltooid"...', label: 'Zoeken in "Voltooid"',
    });
    await search(view, 'zoekwoord');
    expect(section(view).props()).toMatchObject({
      cardIds: ['done'], emptyText: 'Geen items gevonden voor deze zoekterm.',
    });
    expect(hidden(view)).toContain('done');
  });
});
