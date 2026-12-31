import { ref, computed, reactive } from 'vue';
import { enableAutoUnmount, mount } from '@vue/test-utils';
import { afterEach, describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../components/cards/CategoryPanes.vue', () => ({
  default: {
    name: 'CategoryPanes',
    props: ['title', 'icon', 'config', 'category', 'cards', 'completedTotal'],
    template: '<div><slot name="toolbar" /><slot /></div>',
  },
}));

const route = reactive<{ params: { category?: string } }>({ params: {} });
vi.mock('vue-router', () => ({ useRoute: () => route }));

vi.mock('@tanstack/vue-query', () => ({
  useQueryClient: vi.fn(() => ({})),
}));

vi.mock('../api/hooks', () => ({
  useCards: vi.fn(),
  useReadingList: vi.fn(),
  useAccounts: vi.fn(),
  useMe: vi.fn(),
}));

vi.mock('../api/mentions', () => ({
  prefetchMentionsForCards: vi.fn(),
}));

vi.mock('../api/cardContent', async () => {
  const { computed } = await import('vue');
  return {
    useCardsContent: () =>
      computed(() => ({
        content: () => undefined,
        isMissing: () => false,
        isLoading: false,
        isError: false,
        isPaused: false,
        refetch: () => {},
      })),
  };
});

vi.mock('../composables/useSelectedCard', () => ({
  useSelectedCard: vi.fn(),
}));

vi.mock('../composables/useHint', () => ({
  useHint: vi.fn(),
}));

vi.mock('../components/cards/EmptyState.vue', () => ({
  default: { name: 'EmptyState', template: '<div />' },
}));

vi.mock('../components/RetentionIntroBanner.vue', () => ({
  default: { name: 'RetentionIntroBanner', template: '<div />' },
}));

vi.mock('../components/cards/CardListView.vue', () => ({
  default: {
    name: 'CardListView',
    props: ['cards', 'contextCards', 'content', 'config', 'category', 'sectionHintActive', 'actionsHintActive', 'rowHintActive'],
    emits: ['openCard', 'sectionHintClose', 'actionsHintClose', 'rowHintClose'],
    template: '<div />',
  },
}));

// CardDetailsModal is async (defineAsyncComponent), but since selected=null
// the v-if is false so it is never mounted. Mock so dynamic import doesn't fail.
vi.mock('../components/cards/CardDetailsModal.vue', () => ({
  default: {
    name: 'CardDetailsModal',
    props: ['card', 'tourStep'],
    emits: ['close'],
    template: '<div />',
  },
}));

vi.mock('../components/cards/cardListConfig', () => ({
  nogTeDoenCardListConfig: {},
  sectionBySlug: (_: unknown, slug?: string) => slug && { slug },
}));

import * as hooks from '../api/hooks';
import * as hintComposable from '../composables/useHint';
import * as selectedCardComposable from '../composables/useSelectedCard';
import type { Card } from '../types/api';
import NogTeDoen from './NogTeDoen.vue';

function makeCard(overrides: Partial<Card> = {}): Card {
  return {
    id: 'c1',
    account_id: null,
    source: 'mattermost',
    source_id: 'post-1',
    track: 'todo',
    position: 100,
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

enableAutoUnmount(afterEach);

describe('NogTeDoen tour state-machine', () => {
  const dismiss = vi.fn();
  const openCard = vi.fn();
  const closeCard = vi.fn(() => { selectedCard.value = null; });
  let selectedCard: ReturnType<typeof ref<Card | null>>;
  let accountsPending: ReturnType<typeof ref<boolean>>;
  let mePending: ReturnType<typeof ref<boolean>>;

  beforeEach(() => {
    route.params = {};
    dismiss.mockClear();
    openCard.mockClear();
    closeCard.mockClear();
    selectedCard = ref<Card | null>(null);
    accountsPending = ref(false);
    mePending = ref(false);

    vi.mocked(hooks.useCards).mockReturnValue({
      data: ref({ items: [makeCard()], total: 1, has_more: false }),
      isLoading: ref(false),
      isSuccess: ref(true),
    } as unknown as ReturnType<typeof hooks.useCards>);

    vi.mocked(hooks.useReadingList).mockReturnValue({
      data: ref({ items: [], total: 0, has_more: false }),
      isLoading: ref(false),
    } as unknown as ReturnType<typeof hooks.useReadingList>);

    vi.mocked(hooks.useAccounts).mockReturnValue({
      data: ref({ accounts: [] }),
      isLoading: ref(false),
      isPending: accountsPending,
    } as unknown as ReturnType<typeof hooks.useAccounts>);

    vi.mocked(hooks.useMe).mockReturnValue({
      data: ref({ authenticated: true }),
      isLoading: ref(false),
      isPending: mePending,
    } as unknown as ReturnType<typeof hooks.useMe>);

    vi.mocked(hintComposable.useHint).mockReturnValue({
      active: computed(() => true),
      dismiss,
    });

    vi.mocked(selectedCardComposable.useSelectedCard).mockReturnValue({
      selectedId: ref(null),
      selected: selectedCard,
      open: openCard,
      close: closeCard,
    } as unknown as ReturnType<typeof selectedCardComposable.useSelectedCard>);
  });

  it('walks the steps: section -> actions -> row', async () => {
    const wrapper = mount(NogTeDoen);
    const list = wrapper.findComponent({ name: 'CardListView' });
    // The tour starts at the section step; there is no menu step anymore.
    expect(list.props('sectionHintActive')).toBe(true);            // step 2
    list.vm.$emit('sectionHintClose', 'dismissed');
    await wrapper.vm.$nextTick();
    expect(list.props('actionsHintActive')).toBe(true);            // step 3
    list.vm.$emit('actionsHintClose', 'dismissed');
    await wrapper.vm.$nextTick();
    expect(list.props('rowHintActive')).toBe(true);                // step 4
  });

  // A hint outside a running tour still emits close; acting on it would
  // eventually reach step 4 and open the demo card over the user's own work.
  it('ignores a close when no tour is running', async () => {
    vi.mocked(hintComposable.useHint).mockReturnValue({
      active: computed(() => false),
      dismiss,
    });
    const wrapper = mount(NogTeDoen);
    const list = wrapper.findComponent({ name: 'CardListView' });
    for (let i = 0; i < 4; i++) {
      list.vm.$emit('rowHintClose', 'dismissed');
      await wrapper.vm.$nextTick();
    }
    expect(openCard).not.toHaveBeenCalled();
    expect(list.props('cards')).toHaveLength(1);
  });

  // Steps 4-7 only render inside the card, so a card opened by the user on a list
  // step left the tour invisible with the skip button still floating.
  it('follows the user into a card and back out', async () => {
    const wrapper = mount(NogTeDoen);
    const list = wrapper.findComponent({ name: 'CardListView' });
    expect(list.props('sectionHintActive')).toBe(true);

    // Opening a card moves the tour to the in-card steps, so no list hint is up.
    selectedCard.value = makeCard({ id: 'mine' });
    await wrapper.vm.$nextTick();
    expect(list.props('sectionHintActive')).toBe(false);
    expect(list.props('actionsHintActive')).toBe(false);
    expect(list.props('rowHintActive')).toBe(false);

    // Closing it puts the tour back on the step that invites you in.
    selectedCard.value = null;
    await wrapper.vm.$nextTick();
    expect(list.props('rowHintActive')).toBe(true);
  });

  it('the skip button ends the tour', async () => {
    const wrapper = mount(NogTeDoen);
    wrapper.findComponent({ name: 'SkipTourButton' }).vm.$emit('skip');
    await wrapper.vm.$nextTick();
    expect(dismiss).toHaveBeenCalledOnce();
  });

  // The banners App.vue puts above the router view would otherwise mount under
  // an already-open coach-mark and shove it down the page.
  it.each([
    ['accounts', () => accountsPending],
    ['me', () => mePending],
  ])('holds the tour while the %s query is still pending', async (_name, pending) => {
    pending().value = true;
    const wrapper = mount(NogTeDoen);
    const list = wrapper.findComponent({ name: 'CardListView' });
    expect(list.props('sectionHintActive')).toBe(false);
    // The demo card stays out of the list too, so nothing reshuffles on start.
    expect(list.props('cards')).toHaveLength(1);

    pending().value = false;
    await wrapper.vm.$nextTick();
    expect(list.props('sectionHintActive')).toBe(true);
    expect(list.props('cards')).toHaveLength(2);
  });

  it('waits while the page shows one category, and goes on after that', async () => {
    const wrapper = mount(NogTeDoen);
    const list = wrapper.findComponent({ name: 'CardListView' });
    route.params = { category: 'backlog' };
    await wrapper.vm.$nextTick();
    expect(list.props()).toMatchObject({ category: { slug: 'backlog' }, sectionHintActive: false });
    expect(list.props('cards')).toHaveLength(1);
    expect(wrapper.findComponent({ name: 'SkipTourButton' }).exists()).toBe(false);

    route.params = { category: '' };
    await wrapper.vm.$nextTick();
    expect(list.props('sectionHintActive')).toBe(true);
  });

  it('closes the card on the way to another category, and goes on before that card', async () => {
    const wrapper = mount(NogTeDoen);
    const list = wrapper.findComponent({ name: 'CardListView' });
    selectedCard.value = makeCard({ id: 'mine' });
    await wrapper.vm.$nextTick();
    expect(closeCard).not.toHaveBeenCalled();

    route.params = { category: 'backlog' };
    await wrapper.vm.$nextTick();
    expect(closeCard).toHaveBeenCalledOnce();
    route.params = {};
    await wrapper.vm.$nextTick();
    expect(list.props('rowHintActive')).toBe(true);
  });

  it('gives the panel what it counts', () => {
    const panes = mount(NogTeDoen).findComponent({ name: 'CategoryPanes' });
    expect(panes.props()).toMatchObject({ title: 'Nog te doen', category: undefined, completedTotal: 0 });
    // Without the card of the tour, which no category shows.
    expect(panes.props('cards')).toHaveLength(1);
  });
});
