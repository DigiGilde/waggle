import { ref, computed, reactive } from 'vue';
import { mount } from '@vue/test-utils';
import { describe, it, expect, vi } from 'vitest';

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
  useReadingList: vi.fn(() => ({
    data: ref({ items: [], total: 0, has_more: false }),
    isLoading: ref(false),
  })),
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

const closeCard = vi.hoisted(() => vi.fn());
vi.mock('../composables/useSelectedCard', () => ({
  useSelectedCard: vi.fn(() => ({
    selectedId: ref(null),
    selected: computed(() => null),
    open: vi.fn(),
    close: closeCard,
  })),
}));

vi.mock('../components/RetentionIntroBanner.vue', () => ({
  default: { name: 'RetentionIntroBanner', template: '<div />' },
}));

vi.mock('../components/cards/CardListView.vue', () => ({
  default: {
    name: 'CardListView',
    props: ['cards', 'content', 'config', 'category'],
    emits: ['openCard'],
    template: '<div />',
  },
}));

// Async (defineAsyncComponent) but never mounted here, since selected=null.
// Mocked so the dynamic import cannot fail.
vi.mock('../components/cards/CardDetailsModal.vue', () => ({
  default: { name: 'CardDetailsModal', props: ['card'], emits: ['close'], template: '<div />' },
}));

vi.mock('../components/cards/cardListConfig', () => ({
  readingListCardListConfig: {},
  sectionBySlug: (_: unknown, slug?: string) => slug && { slug },
}));

import ReadingList from './ReadingList.vue';

describe('ReadingList', () => {
  it('shows the category in the address, or all of them', async () => {
    const wrapper = mount(ReadingList);
    const panes = wrapper.findComponent({ name: 'CategoryPanes' });
    const list = wrapper.findComponent({ name: 'CardListView' });
    expect(panes.props()).toMatchObject({ title: 'Leeslijst', category: undefined, cards: [] });
    expect(list.props('category')).toBeUndefined();
    expect(closeCard).not.toHaveBeenCalled();

    route.params = { category: 'gelezen' };
    await wrapper.vm.$nextTick();
    expect(panes.props('category')).toEqual({ slug: 'gelezen' });
    expect(list.props('category')).toEqual({ slug: 'gelezen' });
    expect(closeCard).toHaveBeenCalledOnce();
  });
});
