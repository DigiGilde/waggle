import { h, ref } from 'vue';
import { mount } from '@vue/test-utils';
import { afterEach, describe, it, expect, vi, beforeEach } from 'vitest';

import CardListView from './CardListView.vue';
import { nogTeDoenCardListConfig, readingListCardListConfig, sectionBySlug } from './cardListConfig';
import type { CardContentLookup } from '../../api/cardContent';
import type { Card } from '../../types/api';
import { resetSectionCollapseState } from '../../stores/sectionCollapseState';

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
    props: ['sectionId', 'cardIds', 'hiddenIds', 'renderItem', 'open', 'hasHeading', 'emptyText', 'hintActive'],
    setup(p: { cardIds: string[]; renderItem: (id: string, pos: number, size: number) => unknown; open: boolean }) {
      return () =>
        h(
          'div',
          p.open
            ? p.cardIds.map((id: string, i: number) =>
                (p.renderItem as (id: string, pos: number, size: number) => unknown)(
                  id,
                  i,
                  p.cardIds.length,
                ),
              )
            : [],
        );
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

// Settled content lookup: this suite is about sectioning and hints, not about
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
    // started_at set -> partitionTodoSections puts it in doe-nu (first cards section)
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

describe('CardListView tour hint', () => {
  beforeEach(() => {
    resetSectionCollapseState();
  });

  // The section hint lives on the section header inside SortableSection, so it
  // reaches it as a prop rather than as a wrapping Hint component.
  function hintedSection(wrapper: ReturnType<typeof mount>) {
    return wrapper
      .findAllComponents({ name: 'SortableSection' })
      .find((s) => s.props('hintActive') === true);
  }

  it('activates the section hint when sectionHintActive', () => {
    const wrapper = mount(CardListView, {
      props: {
        cards: [makeCard()],
        contextCards: [],
        content: lookup,
        config: nogTeDoenCardListConfig,
        sectionHintActive: true,
      },
    });
    expect(hintedSection(wrapper)).toBeDefined();
  });

  it('leaves the section hint inactive when sectionHintActive is false', () => {
    const wrapper = mount(CardListView, {
      props: {
        cards: [makeCard()],
        contextCards: [],
        content: lookup,
        config: nogTeDoenCardListConfig,
        sectionHintActive: false,
      },
    });
    expect(hintedSection(wrapper)).toBeUndefined();
  });

  it('anchors the section hint to hintSectionKey even when that section is empty', () => {
    // Card with started_at=null, viewed_at=null -> goes to "nieuw", so "doe-nu" is
    // empty. A newcomer's cards all land in "nieuw", but the hint explains "Doe nu",
    // so it must stay there rather than follow the cards.
    const card = makeCard({ id: 'c-nieuw', started_at: null, viewed_at: null });
    const wrapper = mount(CardListView, {
      props: {
        cards: [card],
        contextCards: [],
        content: lookup,
        config: nogTeDoenCardListConfig,
        sectionHintActive: true,
      },
    });
    const section = hintedSection(wrapper);
    expect(section).toBeDefined();
    expect(section!.props('sectionId')).toBe('doe-nu');
    expect(section!.props('cardIds')).toEqual([]);
  });

  it('passes actionsHintActive to the first card of the first section', () => {
    const wrapper = mount(CardListView, {
      props: {
        cards: [makeCard({ started_at: '2026-01-01T00:00:00Z' })],
        contextCards: [],
        content: lookup,
        config: nogTeDoenCardListConfig,
        actionsHintActive: true,
      },
    });
    const rows = wrapper.findAllComponents({ name: 'CardRow' });
    expect(rows[0].props('actionsHintActive')).toBe(true);
  });
});

describe('CardListView state tag', () => {
  beforeEach(() => {
    resetSectionCollapseState();
    localStorage.setItem('waggle:section-collapse-v1', JSON.stringify({ voltooid: true }));
  });

  it('hides the row state tag in "Voltooid", whose label already says it', () => {
    const wrapper = mount(CardListView, {
      props: {
        cards: [
          makeCard({ id: 'open' }),
          makeCard({ id: 'done', completed_at: '2026-01-02T00:00:00Z' }),
        ],
        contextCards: [],
        content: lookup,
        config: nogTeDoenCardListConfig,
      },
    });
    const rows = wrapper.findAllComponents({ name: 'CardRow' });
    const hide = Object.fromEntries(rows.map((r) => [r.props('card').id, r.props('hideStateTag')]));
    expect(hide).toEqual({ open: false, done: true });
  });
});

describe('CardListView search', () => {
  beforeEach(() => {
    resetSectionCollapseState();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  async function search(wrapper: ReturnType<typeof mount>, term: string) {
    wrapper.findComponent({ name: 'SearchRow' }).props('onChange')(term);
    await vi.advanceTimersByTimeAsync(150);
  }

  it('filters only once typing pauses, and clears at once', async () => {
    const wrapper = mount(CardListView, {
      props: {
        cards: [makeCard({ id: 'hit', position: 200, notes: 'zoekwoord' }), makeCard({ id: 'miss', position: 100 })],
        contextCards: [],
        content: lookup,
        config: nogTeDoenCardListConfig,
      },
    });
    const hidden = () =>
      [...wrapper.findAllComponents({ name: 'SortableSection' }).find((s) => s.props('sectionId') === 'doe-nu')!.props('hiddenIds')];
    const onChange = wrapper.findComponent({ name: 'SearchRow' }).props('onChange');

    onChange('zoek');
    await vi.advanceTimersByTimeAsync(100);
    onChange('zoekwoord');
    await vi.advanceTimersByTimeAsync(100);
    expect(hidden()).toEqual([]);
    await vi.advanceTimersByTimeAsync(50);
    expect(hidden()).toEqual(['miss']);

    onChange('');
    await wrapper.vm.$nextTick();
    expect(hidden()).toEqual([]);

    // Closing the field before a term lands must cancel it.
    onChange('zoekwoord');
    onChange('');
    await vi.advanceTimersByTimeAsync(150);
    expect(hidden()).toEqual([]);
  });

  it('hides non-matching cards instead of unmounting them', async () => {
    const wrapper = mount(CardListView, {
      props: {
        cards: [
          makeCard({ id: 'hit', position: 200, notes: 'zoekwoord' }),
          makeCard({ id: 'miss', position: 100 }),
        ],
        contextCards: [],
        content: lookup,
        config: nogTeDoenCardListConfig,
      },
    });
    const section = () =>
      wrapper.findAllComponents({ name: 'SortableSection' }).find((s) => s.props('sectionId') === 'doe-nu')!;
    const rowVm = (id: string) =>
      wrapper.findAllComponents({ name: 'CardRow' }).find((r) => r.props('card').id === id)!.vm;
    const missRow = rowVm('miss');
    await search(wrapper, 'zoekwoord');
    expect(section().props('cardIds')).toEqual(['hit', 'miss']);
    expect([...section().props('hiddenIds')]).toEqual(['miss']);

    await search(wrapper, '');
    expect(section().props('hiddenIds').size).toBe(0);
    expect(rowVm('miss')).toBe(missRow);
  });

  it('mounts only the matches in a section the search opened', async () => {
    const backlog = { started_at: null, viewed_at: '2026-01-01T00:00:00Z' };
    const wrapper = mount(CardListView, {
      props: {
        cards: [
          makeCard({ id: 'hit', position: 200, notes: 'zoekwoord', ...backlog }),
          makeCard({ id: 'miss', position: 100, ...backlog }),
        ],
        contextCards: [],
        content: lookup,
        config: nogTeDoenCardListConfig,
      },
    });
    const section = () =>
      wrapper.findAllComponents({ name: 'SortableSection' }).find((s) => s.props('sectionId') === 'backlog')!;
    expect(section().props('open')).toBe(false);

    await search(wrapper, 'zoekwoord');
    expect(section().props('open')).toBe(true);
    expect(section().props('cardIds')).toEqual(['hit']);
  });
});

describe('CardListView with one category', () => {
  const category = sectionBySlug(nogTeDoenCardListConfig, 'voltooid')!;
  const cards = [makeCard(), makeCard({ id: 'c2', completed_at: '2026-01-02T00:00:00Z' })];

  beforeEach(() => {
    localStorage.clear();
    resetSectionCollapseState();
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function mountView(props: Record<string, unknown> = {}) {
    return mount(CardListView, {
      props: { cards, config: nogTeDoenCardListConfig, content: lookup, category, ...props },
    });
  }
  type View = ReturnType<typeof mountView>;
  const sections = (view: View) => view.findAllComponents({ name: 'SortableSection' }).map((s) => s.props());
  async function search(view: View, term: string) {
    view.getComponent({ name: 'SearchRow' }).props('onChange')(term);
    await vi.advanceTimersByTimeAsync(200);
  }

  it('shows just that one, open and without a heading, also when it is folded among the others', () => {
    const view = mountView();
    expect(sections(view)).toMatchObject([
      { sectionId: 'voltooid', cardIds: ['c2'], open: true, hasHeading: false, emptyText: 'Nog niks voltooid.' },
    ]);
    expect(view.findAllComponents({ name: 'CardRow' })).toHaveLength(1);
    expect(view.findComponent({ name: 'ProblemsSection' }).exists()).toBe(false);
  });

  it('shows all of them again without one, folded as they were', async () => {
    const view = mountView();
    await view.setProps({ category: undefined });
    expect(sections(view).map((s) => [s.sectionId, s.open, s.hasHeading])).toContainEqual(['voltooid', false, true]);
    expect(view.findComponent({ name: 'ProblemsSection' }).exists()).toBe(true);
  });

  it('searches in that one, and says so', async () => {
    const view = mountView();
    const field = view.getComponent({ name: 'SearchRow' });
    expect(field.props()).toMatchObject({ placeholder: 'Zoek in "Voltooid"...', label: 'Zoeken in "Voltooid"' });
    await search(view, 'komt nergens voor');
    expect(sections(view)).toMatchObject([
      { cardIds: ['c2'], hiddenIds: new Set(['c1', 'c2']), emptyText: 'Geen items gevonden voor deze zoekterm.' },
    ]);
  });

  const isOpenIn = (view: View) => sections(view).find((s) => s.sectionId === 'voltooid')!.open;

  it('goes on with the search among all of them, and folds them again after it', async () => {
    const view = mountView();
    await search(view, 'algemeen');
    await view.setProps({ category: undefined });
    expect(isOpenIn(view)).toBe(true);
    await search(view, '');
    expect(isOpenIn(view)).toBe(false);
  });

  it('stays folded among the others when the page is left during a search in it', async () => {
    const view = mountView();
    await search(view, 'algemeen');
    view.unmount();
    expect(isOpenIn(mountView({ category: undefined }))).toBe(false);
  });

  it('says that the whole list is empty, not just this part of it', () => {
    const view = mountView({
      cards: [],
      config: readingListCardListConfig,
      category: sectionBySlug(readingListCardListConfig, 'gelezen'),
    });
    expect(sections(view)).toEqual([]);
    expect(view.get('nldd-inline-dialog').attributes('text')).toBe('Nog niks in je leeslijst');
  });
});
