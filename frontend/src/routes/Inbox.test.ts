import { ref, computed } from 'vue';
import { mount } from '@vue/test-utils';
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@tanstack/vue-query', () => ({
  useQueryClient: vi.fn(() => ({})),
}));

vi.mock('vue-router', () => ({
  useRoute: vi.fn(() => ({ query: {} })),
  useRouter: vi.fn(() => ({ replace: vi.fn() })),
}));

vi.mock('../api/hooks', () => ({
  useCards: vi.fn(),
  useReadingList: vi.fn(),
  useAccounts: vi.fn(),
}));

vi.mock('../api/mentions', () => ({
  prefetchMentionsForCards: vi.fn(),
}));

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

vi.mock('../components/topnav/TopNav.vue', () => ({
  default: {
    name: 'TopNav',
    props: ['showSearch'],
    template: '<div />',
  },
}));

vi.mock('../components/cards/CardListView.vue', () => ({
  default: {
    name: 'CardListView',
    props: ['cards', 'contextCards', 'config', 'sectionHintActive', 'actionsHintActive', 'rowHintActive'],
    emits: ['openCard', 'sectionHintClose', 'actionsHintClose', 'rowHintClose'],
    template: '<div />',
  },
}));

// CardDetailsModal is async (defineAsyncComponent), but since selected=null
// the v-if is false so it is never mounted. Mock so dynamic import doesn't fail.
vi.mock('../components/cards/CardDetailsModal.vue', () => ({
  default: { name: 'CardDetailsModal', props: ['card'], emits: ['close'], template: '<div />' },
}));

vi.mock('../components/cards/cardListConfig', () => ({
  inboxCardListConfig: {},
}));

import * as hooks from '../api/hooks';
import * as hintComposable from '../composables/useHint';
import * as selectedCardComposable from '../composables/useSelectedCard';
import type { Card } from '../types/api';
import Inbox from './Inbox.vue';

function makeCard(overrides: Partial<Card> = {}): Card {
  return {
    id: 'c1',
    account_id: null,
    source: 'mattermost',
    source_id: 'post-1',
    track: 'inbox',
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
    source_data: {},
    notes: '',
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

describe('Inbox tour state-machine', () => {
  const dismiss = vi.fn();

  beforeEach(() => {
    dismiss.mockClear();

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
    } as unknown as ReturnType<typeof hooks.useAccounts>);

    vi.mocked(hintComposable.useHint).mockReturnValue({
      active: computed(() => true),
      dismiss,
    });

    vi.mocked(selectedCardComposable.useSelectedCard).mockReturnValue({
      selectedId: ref(null),
      selected: computed(() => null),
      open: vi.fn(),
      close: vi.fn(),
    } as unknown as ReturnType<typeof selectedCardComposable.useSelectedCard>);
  });

  it('walks the steps: section -> actions -> row', async () => {
    const wrapper = mount(Inbox);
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

  it('ignored on any step skips the whole tour', async () => {
    const wrapper = mount(Inbox);
    const list = wrapper.findComponent({ name: 'CardListView' });
    list.vm.$emit('sectionHintClose', 'ignored');
    await wrapper.vm.$nextTick();
    expect(dismiss).toHaveBeenCalledOnce();
    expect(list.props('actionsHintActive')).toBe(false);
  });

  it('renders the page title as the only h1', () => {
    const wrapper = mount(Inbox);
    const h1 = wrapper.findAll('h1');
    expect(h1.length).toBe(1);
    expect(h1[0].text()).toBe('Inbox');
  });
});
