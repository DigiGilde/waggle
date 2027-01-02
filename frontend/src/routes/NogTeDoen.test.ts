import { ref, computed, reactive } from 'vue';
import { enableAutoUnmount, mount } from '@vue/test-utils';
import { afterEach, describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../components/cards/CardCategories.vue', () => ({
  default: {
    name: 'CardCategories',
    props: ['title', 'config', 'category', 'cards', 'content', 'query', 'openId', 'completedTotal', 'hintActive', 'tourStep'],
    emits: ['hintClose', 'tourClose'],
    template: '<div><slot name="toolbar" /><slot /><slot name="dock" /></div>',
  },
}));

const route = reactive<{ params: { category?: string; cardId?: string } }>({ params: {} });
const push = vi.fn(({ params }: { params: { category: string; cardId: string } }) => {
  route.params = params;
});
vi.mock('vue-router', () => ({ useRoute: () => route, useRouter: () => ({ push }) }));
const stepUp = vi.fn();
vi.mock('../composables/useStepUp', () => ({ useStepUp: () => stepUp }));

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
    props: ['cards', 'contextCards', 'content', 'config', 'category', 'actionsHintActive', 'rowHintActive'],
    emits: ['openCard', 'actionsHintClose', 'rowHintClose'],
    template: '<div />',
  },
}));

import * as hooks from '../api/hooks';
import * as hintComposable from '../composables/useHint';
import { ONBOARDING_CARD_ID } from '../lib/onboardingCard';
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

describe('NogTeDoen', () => {
  const dismiss = vi.fn();
  let accountsPending: ReturnType<typeof ref<boolean>>;
  let mePending: ReturnType<typeof ref<boolean>>;
  const tourActive = ref(true);
  const tourKnown = ref(true);
  /** What the address becomes when a message opens or closes. */
  const open = (cardId: string) => {
    route.params = { category: 'doe-nu', cardId };
  };

  beforeEach(() => {
    route.params = {};
    dismiss.mockClear();
    push.mockClear();
    stepUp.mockClear();
    tourActive.value = true;
    tourKnown.value = true;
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
      active: computed(() => tourActive.value),
      isKnown: tourKnown,
      dismiss,
    });
  });

  const panesOf = (wrapper: ReturnType<typeof mount>) => wrapper.getComponent({ name: 'CardCategories' });

  it('walks the steps: category -> actions -> row', async () => {
    const wrapper = mount(NogTeDoen);
    const panes = panesOf(wrapper);
    const list = wrapper.findComponent({ name: 'CardListView' });
    expect(panes.props('hintActive')).toBe(true);
    panes.vm.$emit('hintClose', 'dismissed');
    await wrapper.vm.$nextTick();
    expect(panes.props('hintActive')).toBe(false);
    expect(list.props('actionsHintActive')).toBe(true);
    list.vm.$emit('actionsHintClose', 'dismissed');
    await wrapper.vm.$nextTick();
    expect(list.props('rowHintActive')).toBe(true);
  });

  // A hint outside a running tour still emits close; acting on it would
  // eventually reach step 4 and open the demo card over the user's own work.
  it('ignores a close when no tour is running', async () => {
    tourActive.value = false;
    const wrapper = mount(NogTeDoen);
    const list = wrapper.findComponent({ name: 'CardListView' });
    for (let i = 0; i < 4; i++) {
      list.vm.$emit('rowHintClose', 'dismissed');
      await wrapper.vm.$nextTick();
    }
    expect(push).not.toHaveBeenCalled();
    expect(list.props('cards')).toHaveLength(1);
  });

  // Steps 4-7 are on the page of a card, so without this a card the reader opens
  // on a list step leaves only the button to skip the tour.
  it('follows the reader into a card and back out', async () => {
    const wrapper = mount(NogTeDoen);
    const panes = panesOf(wrapper);
    const list = wrapper.findComponent({ name: 'CardListView' });
    expect(panes.props()).toMatchObject({ hintActive: true, tourStep: 1 });

    open('mine');
    await wrapper.vm.$nextTick();
    expect(panes.props()).toMatchObject({ openId: 'mine', hintActive: false, tourStep: 4 });
    expect(list.props()).toMatchObject({ actionsHintActive: false, rowHintActive: false });

    // Back on the step that asks to open one.
    route.params = {};
    await wrapper.vm.$nextTick();
    expect(list.props('rowHintActive')).toBe(true);
  });

  it('opens its own card for the steps about a message, and ends after the last one', async () => {
    const wrapper = mount(NogTeDoen);
    const panes = panesOf(wrapper);
    for (let i = 0; i < 3; i++) panes.vm.$emit('hintClose', 'dismissed');
    expect(push).toHaveBeenCalledExactlyOnceWith({
      name: 'nog-te-doen-message', params: { category: 'doe-nu', cardId: ONBOARDING_CARD_ID },
    });
    await wrapper.vm.$nextTick();
    expect(panes.props()).toMatchObject({ openId: ONBOARDING_CARD_ID, tourStep: 4 });

    for (let i = 0; i < 3; i++) panes.vm.$emit('tourClose', 'dismissed');
    expect(dismiss).not.toHaveBeenCalled();
    panes.vm.$emit('tourClose', 'dismissed');
    expect(dismiss).toHaveBeenCalledOnce();
  });

  it('closes its own card when it ends, and not one of the reader', async () => {
    const wrapper = mount(NogTeDoen);
    open('mine');
    await wrapper.vm.$nextTick();
    tourActive.value = false;
    await wrapper.vm.$nextTick();
    expect(stepUp).not.toHaveBeenCalled();

    tourActive.value = true;
    open(ONBOARDING_CARD_ID);
    await wrapper.vm.$nextTick();
    expect(stepUp).not.toHaveBeenCalled();
    tourActive.value = false;
    await wrapper.vm.$nextTick();
    expect(stepUp).toHaveBeenCalledExactlyOnceWith({ name: 'nog-te-doen' });
  });

  it('leaves its own card when that is opened without a tour, once the settings say so', async () => {
    tourActive.value = false;
    tourKnown.value = false;
    open(ONBOARDING_CARD_ID);
    const wrapper = mount(NogTeDoen);
    expect(stepUp).not.toHaveBeenCalled();
    tourKnown.value = true;
    await wrapper.vm.$nextTick();
    expect(stepUp).toHaveBeenCalledOnce();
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
    expect(panesOf(wrapper).props('hintActive')).toBe(false);
    // The demo card stays out of the list too, so nothing reshuffles on start.
    expect(list.props('cards')).toHaveLength(1);

    pending().value = false;
    await wrapper.vm.$nextTick();
    expect(panesOf(wrapper).props('hintActive')).toBe(true);
    expect(list.props('cards')).toHaveLength(2);
  });

  it('waits while the page shows another category, and goes on after that', async () => {
    const wrapper = mount(NogTeDoen);
    const list = wrapper.findComponent({ name: 'CardListView' });
    route.params = { category: 'backlog' };
    await wrapper.vm.$nextTick();
    expect(list.props('category')).toMatchObject({ slug: 'backlog' });
    expect(panesOf(wrapper).props('hintActive')).toBe(false);
    expect(list.props('cards')).toHaveLength(1);
    expect(wrapper.findComponent({ name: 'SkipTourButton' }).exists()).toBe(false);

    route.params = { category: '' };
    await wrapper.vm.$nextTick();
    expect(panesOf(wrapper).props('hintActive')).toBe(true);
  });

  it('goes on before the card when the reader leaves it for another category', async () => {
    const wrapper = mount(NogTeDoen);
    open('mine');
    await wrapper.vm.$nextTick();
    route.params = { category: 'backlog' };
    await wrapper.vm.$nextTick();
    route.params = {};
    await wrapper.vm.$nextTick();
    expect(wrapper.findComponent({ name: 'CardListView' }).props('rowHintActive')).toBe(true);
  });

  it('opens a message on a page within the category', async () => {
    tourActive.value = false;
    route.params = { category: 'backlog' };
    const wrapper = mount(NogTeDoen);
    wrapper.findComponent({ name: 'CardListView' }).vm.$emit('openCard', 'c1');
    expect(push).toHaveBeenCalledExactlyOnceWith({
      name: 'nog-te-doen-message', params: { category: 'backlog', cardId: 'c1' },
    });
  });

  it('gives the panel what it counts', () => {
    const panes = mount(NogTeDoen).findComponent({ name: 'CardCategories' });
    expect(panes.props()).toMatchObject({ title: 'Nog te doen', category: { slug: 'doe-nu' }, completedTotal: 0 });
    // With the card of the tour, as the list has it too.
    expect(panes.props('cards')).toHaveLength(2);
  });
});
