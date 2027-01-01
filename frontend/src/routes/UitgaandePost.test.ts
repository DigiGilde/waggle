import { ref } from 'vue';
import { mount, flushPromises } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Card, ScheduledPost } from '../types/api';

vi.mock('../composables/useStepUp', () => ({ useStepUp: () => vi.fn() }));

const route = { name: 'outbox' };
const push = vi.fn();
vi.mock('vue-router', () => ({ useRoute: () => route, useRouter: () => ({ push }) }));

let openCard: (id: string) => void;
vi.mock('../composables/useOpenStoppedPost', () => ({
  useOpenStoppedPost: (open: typeof openCard) => {
    openCard = open;
    return { open: vi.fn(), isOpening: () => false };
  },
}));
vi.mock('../composables/useDismissStoppedPost', () => ({
  useDismissStoppedPost: () => ({ dismiss: vi.fn() }),
}));
vi.mock('../composables/useResendPost', () => ({
  useResendPost: () => ({ resend: vi.fn() }),
}));

vi.mock('../components/ReleaseNotesBanner.vue', () => ({
  default: { name: 'ReleaseNotesBanner', template: '<div />' },
}));
vi.mock('../components/MmStatusBanner.vue', () => ({
  default: { name: 'MmStatusBanner', template: '<div />' },
}));
vi.mock('../components/SendProblemsBanner.vue', () => ({
  default: { name: 'SendProblemsBanner', template: '<div />' },
}));

vi.mock('../api/hooks', () => ({
  useAccounts: vi.fn(() => ({ data: ref({ accounts: [] }), isLoading: ref(false) })),
  useCards: vi.fn(() => ({ data: cardsData, isLoading: ref(false) })),
  useReadingList: vi.fn(() => ({ data: ref({ items: [], total: 0, has_more: false }), isLoading: ref(false) })),
  useSettings: vi.fn(() => ({ data: ref({ open_links_in_desktop_app: false }), isLoading: ref(false) })),
}));
vi.mock('../api/cardContent', () => ({
  useCardsContent: () => ({ content: () => undefined }),
}));
vi.mock('../api/mentions', () => ({
  useResolvedMentions: () => ({ data: { value: {} } }),
}));

vi.mock('../components/scheduling/QueuedRow.vue', () => ({
  default: {
    name: 'QueuedRow',
    props: ['post', 'card', 'cardContent', 'stateTag', 'opening'],
    emits: ['edit'],
    template: '<button class="edit" @click="$emit(\'edit\')" />',
  },
}));

vi.mock('../components/scheduling/ScheduledPostEditDialog.vue', () => ({
  __esModule: true,
  default: { name: 'ScheduledPostEditDialog', props: ['post', 'onClose'], template: '<div />' },
}));

const outboxData = ref<{ items: ScheduledPost[] }>({ items: [] });
const cardsData = ref<{ items: Card[]; total: number; has_more: boolean }>({
  items: [],
  total: 0,
  has_more: false,
});
const cancelMutate = vi.fn();

vi.mock('../api/outgoingPosts', () => ({
  useOutbox: vi.fn(() => ({ data: outboxData, isLoading: ref(false), isError: ref(false) })),
  useCancelScheduled: vi.fn(() => ({ mutate: cancelMutate })),
  useSendNow: vi.fn(() => ({ mutate: vi.fn() })),
}));

import UitgaandePost from './UitgaandePost.vue';

function makePost(overrides: Partial<ScheduledPost> = {}): ScheduledPost {
  return {
    id: 'post-1',
    card_id: 'card-1',
    account_id: 'acc-1',
    channel_id: null,
    channel_type: null,
    channel_display_name: null,
    team_display_name: null,
    state: 'scheduled',
    content: 'Hallo daar',
    scheduled_at: '2026-05-01T09:00:00.000Z',
    sequence: 0,
    abort_on_thread_change: false,
    mark_card_done_on_send: false,
    cancellation_reason: null,
    cancellation_detail: null,
    files: [],
    sent_post_id: null,
    sending_attempts: 0,
    last_error: null,
    last_attempt_at: null,
    created_at: '2026-04-27T00:00:00Z',
    updated_at: '2026-04-27T00:00:00Z',
    ...overrides,
  };
}

async function clickEdit(post: ScheduledPost) {
  outboxData.value = { items: [post] };
  const wrapper = mount(UitgaandePost);
  await wrapper.find('button.edit').trigger('click');
  await vi.dynamicImportSettled();
  await flushPromises();
  return wrapper;
}

describe('UitgaandePost edit', () => {
  beforeEach(() => {
    cancelMutate.mockReset();
    push.mockReset();
    route.name = 'outbox';
    cardsData.value = { items: [], total: 0, has_more: false };
  });

  it.each([
    ['new message', { card_id: null, channel_id: 'chan-1' }],
    ['Postvak reply', { card_id: null, channel_id: 'chan-1', root_id: 'root-1' }],
  ])('opens the edit dialog on a %s without cancelling it', async (_, overrides) => {
    const post = makePost(overrides);
    const wrapper = await clickEdit(post);

    const dialog = wrapper.findComponent({ name: 'ScheduledPostEditDialog' });
    expect(dialog.exists()).toBe(true);
    expect(dialog.props('post')).toEqual(post);
    expect(cancelMutate).not.toHaveBeenCalled();
  });

  it('opens the edit dialog on a card row without cancelling or opening the card', async () => {
    const post = makePost({ card_id: 'card-1' });
    const wrapper = await clickEdit(post);

    expect(wrapper.findComponent({ name: 'ScheduledPostEditDialog' }).props('post')).toEqual(post);
    expect(cancelMutate).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
  });

  it('closing the dialog unmounts it', async () => {
    const wrapper = await clickEdit(makePost());
    const dialog = wrapper.findComponent({ name: 'ScheduledPostEditDialog' });
    (dialog.props('onClose') as () => void)();
    await flushPromises();
    expect(wrapper.findComponent({ name: 'ScheduledPostEditDialog' }).exists()).toBe(false);
  });
});

describe('UitgaandePost message of a stopped post', () => {
  beforeEach(() => {
    push.mockReset();
    route.name = 'outbox';
    mount(UitgaandePost);
  });

  it('opens on a page of its own', () => {
    openCard('card-1');
    expect(push).toHaveBeenCalledExactlyOnceWith({ name: 'outbox-message', params: { cardId: 'card-1' } });
  });

  it('does not take the reader back from where they went in the meantime', () => {
    route.name = 'postvak';
    openCard('card-1');
    expect(push).not.toHaveBeenCalled();
  });
});
