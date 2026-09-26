import { ref, computed } from 'vue';
import { mount } from '@vue/test-utils';
import { describe, it, expect, vi } from 'vitest';

// PageShell mounts it; it has its own test and its own hook needs.
vi.mock('../components/ReleaseNotesBanner.vue', () => ({
  default: { name: 'ReleaseNotesBanner', template: '<div />' },
}));

vi.mock('../components/MmStatusBanner.vue', () => ({
  default: { name: 'MmStatusBanner', template: '<div />' },
}));
vi.mock('../components/SendProblemsBanner.vue', () => ({
  default: { name: 'SendProblemsBanner', template: '<div />' },
}));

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

vi.mock('../composables/useSelectedCard', () => ({
  useSelectedCard: vi.fn(() => ({
    selectedId: ref(null),
    selected: computed(() => null),
    open: vi.fn(),
    close: vi.fn(),
  })),
}));

vi.mock('../components/topnav/TopNav.vue', () => ({
  default: { name: 'TopNav', props: ['showSearch'], template: '<div />' },
}));

vi.mock('../components/RetentionIntroBanner.vue', () => ({
  default: { name: 'RetentionIntroBanner', template: '<div />' },
}));

vi.mock('../components/cards/CardListView.vue', () => ({
  default: {
    name: 'CardListView',
    props: ['cards', 'content', 'config'],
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
}));

import ReadingList from './ReadingList.vue';

describe('ReadingList', () => {
  it('renders the page title as the only h1', () => {
    const wrapper = mount(ReadingList);
    const h1 = wrapper.findAll('h1');
    expect(h1.length).toBe(1);
    expect(h1[0].text()).toBe('Leeslijst');
  });
});
