import { computed, reactive, ref } from 'vue';
import { enableAutoUnmount, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../components/cards/CardCategories.vue', () => ({
  default: {
    name: 'CardCategories',
    props: ['title', 'config', 'category', 'cards', 'content', 'query', 'openId'],
    template: '<div><slot name="toolbar" /><slot /></div>',
  },
}));

const route = reactive<{ params: { category?: string; cardId?: string } }>({ params: {} });
const push = vi.fn();
vi.mock('vue-router', () => ({ useRoute: () => route, useRouter: () => ({ push }) }));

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

vi.mock('../api/cardContent', () => ({
  useCardsContent: () => computed(() => ({ content: () => undefined })),
}));

vi.mock('../components/RetentionIntroBanner.vue', () => ({
  default: { name: 'RetentionIntroBanner', template: '<div />' },
}));

vi.mock('../components/cards/CardListView.vue', () => ({
  default: {
    name: 'CardListView',
    props: ['cards', 'content', 'config', 'category', 'query'],
    emits: ['openCard', 'update:query'],
    template: '<div />',
  },
}));

import ReadingList from './ReadingList.vue';

enableAutoUnmount(afterEach);

describe('ReadingList', () => {
  beforeEach(() => {
    route.params = {};
    push.mockClear();
  });

  it('shows the category in the address, or the first one', async () => {
    const wrapper = mount(ReadingList);
    const panes = wrapper.getComponent({ name: 'CardCategories' });
    const list = wrapper.getComponent({ name: 'CardListView' });
    expect(panes.props()).toMatchObject({ title: 'Leeslijst', category: { slug: 'nog-te-lezen' }, cards: [] });
    expect(list.props('category')).toMatchObject({ slug: 'nog-te-lezen' });

    route.params = { category: 'gelezen' };
    await wrapper.vm.$nextTick();
    expect(panes.props('category')).toMatchObject({ slug: 'gelezen' });
    expect(list.props('category')).toMatchObject({ slug: 'gelezen' });
  });

  it('opens a message on a page within the category', async () => {
    const wrapper = mount(ReadingList);
    const panes = wrapper.getComponent({ name: 'CardCategories' });
    expect(panes.props('openId')).toBeUndefined();
    wrapper.getComponent({ name: 'CardListView' }).vm.$emit('openCard', 'c1');
    expect(push).toHaveBeenCalledExactlyOnceWith({
      name: 'reading-list-message', params: { category: 'nog-te-lezen', cardId: 'c1' },
    });
    route.params = { category: 'nog-te-lezen', cardId: 'c1' };
    await wrapper.vm.$nextTick();
    expect(panes.props('openId')).toBe('c1');
  });

  it('keeps what the list is narrowed down to, for the panel and the way back', async () => {
    const wrapper = mount(ReadingList);
    wrapper.getComponent({ name: 'CardListView' }).vm.$emit('update:query', 'notaris');
    await wrapper.vm.$nextTick();
    expect(wrapper.getComponent({ name: 'CardCategories' }).props('query')).toBe('notaris');
    expect(wrapper.getComponent({ name: 'CardListView' }).props('query')).toBe('notaris');
  });
});
