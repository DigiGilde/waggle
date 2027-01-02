import { ref } from 'vue';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryHistory, createRouter, type Router } from 'vue-router';

import type { Card, ScheduledPost } from '../types/api';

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

vi.mock('../components/PageShell.vue', () => ({
  default: { name: 'PageShell', template: '<div><slot /></div>' },
}));
vi.mock('../components/cards/CardPage.vue', () => ({
  default: { name: 'CardPage', props: ['cardId', 'parent'], template: '<div />' },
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
    props: ['post', 'card', 'cardContent', 'stateTag', 'opening', 'highlighted'],
    emits: ['edit'],
    template: '<button class="edit" @click="$emit(\'edit\')" />',
  },
}));

vi.mock('../components/scheduling/ScheduledPostEditDialog.vue', () => ({
  __esModule: true,
  default: { name: 'ScheduledPostEditDialog', props: ['post', 'onClose'], template: '<div />' },
}));

const outboxData = ref<{ items: ScheduledPost[] }>();
const listData = ref<{ items: ScheduledPost[] }>();
const cardsData = ref<{ items: Card[]; total: number; has_more: boolean }>({
  items: [],
  total: 0,
  has_more: false,
});
const cancelMutate = vi.fn();

vi.mock('../api/outgoingPosts', () => ({
  useOutbox: vi.fn(() => ({ data: outboxData, isLoading: ref(false), isError: ref(false) })),
  useScheduledPosts: () => ({ data: listData }),
  useCancelScheduled: vi.fn(() => ({ mutate: cancelMutate })),
  useSendNow: vi.fn(() => ({ mutate: vi.fn() })),
}));

import { outboxRoute } from '../lib/outboxRoute';
import { hidePanel } from '../stores/hiddenPanels';
import { setSideBySide } from '../stores/menuPanel';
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

const ROWS = [
  makePost({ id: 'wacht', state: 'scheduled' }),
  makePost({ id: 'bezig', state: 'sending' }),
  makePost({ id: 'mislukt', state: 'failed', updated_at: '2026-04-28T00:00:00Z', scheduled_at: null }),
  makePost({ id: 'gestopt', state: 'cancelled', cancellation_reason: 'thread_changed', scheduled_at: null }),
  makePost({ id: 'verzonden', state: 'sent', scheduled_at: '2026-04-01T09:00:00.000Z' }),
  makePost({ id: 'geannuleerd', state: 'cancelled', cancellation_reason: 'cancelled_by_user' }),
];

let router: Router;
let wrapper: VueWrapper;
const path = () => router.currentRoute.value.path;
const categories = () => wrapper.findAll('nldd-list-item')
  .map((row) => row.findAll('nldd-text-cell').map((cell) => cell.attributes('text')).join(' '));
const current = () => wrapper.get('nldd-list-item[current]').attributes('href');
const shown = () => wrapper.findAllComponents({ name: 'QueuedRow' }).map((row) => row.props('post').id);

async function open(at: string, items?: ScheduledPost[]) {
  outboxData.value = items && { items };
  await router.push(at);
  wrapper = mount({ template: '<RouterView />' }, { global: { plugins: [router] }, attachTo: document.body });
  await flushPromises();
}

beforeEach(() => {
  setSideBySide(true);
  hidePanel('categories', false);
  vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(1440);
  cancelMutate.mockReset();
  listData.value = undefined;
  router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/uitgaande-post/:category', name: 'outbox-category', component: UitgaandePost },
      { path: '/uitgaande-post/:category/:cardId', name: 'outbox-message', component: UitgaandePost, meta: { parent: 'outbox-category' } },
      { path: '/', component: { template: '<i />' } },
    ],
  });
});
afterEach(() => {
  wrapper.unmount();
  vi.restoreAllMocks();
});

describe('UitgaandePost categories', () => {
  it.each([
    ['mislukt', ['mislukt', 'gestopt']],
    ['wacht', ['wacht', 'bezig']],
    ['verzonden', ['geannuleerd', 'verzonden']],
  ])('has a page for %s', async (category, ids) => {
    await open(`/uitgaande-post/${category}`, ROWS);
    expect(categories()).toEqual(['Mislukt 2', 'Wacht op verzending 2', 'Verzonden 2']);
    expect(current()).toBe(`/uitgaande-post/${category}`);
    expect(shown()).toEqual(ids);
  });

  it('has no counts before it has its list', async () => {
    await open('/uitgaande-post/wacht');
    expect(categories()).toEqual(['Mislukt', 'Wacht op verzending', 'Verzonden']);
  });

  it('stays on a category that gets empty, and says so', async () => {
    await open('/uitgaande-post/mislukt', ROWS);
    outboxData.value = { items: [] };
    await flushPromises();
    expect(path()).toBe('/uitgaande-post/mislukt');
    expect(wrapper.get('nldd-inline-dialog').attributes('text')).toBe('Niks mislukt.');
  });
});

describe('UitgaandePost opened at a post', () => {
  const scrolled: Element[] = [];
  const AT = '/uitgaande-post/mislukt?bericht=gestopt';
  const marked = () => wrapper.findAllComponents({ name: 'QueuedRow' })
    .filter((row) => row.props('highlighted')).map((row) => row.props('post').id);

  beforeEach(() => {
    window.history.replaceState(null, '');
    scrolled.length = 0;
    vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(function (this: HTMLElement) {
      scrolled.push(this);
    });
  });

  it('marks that post, brings it into view and gives it focus', async () => {
    await open(AT, ROWS);
    expect(marked()).toEqual(['gestopt']);
    const row = wrapper.get('[aria-current="true"] > .edit').element.parentElement;
    expect(scrolled).toEqual([row]);
    expect(document.activeElement).toBe(row);
  });

  it('marks it but stays where the reader is once they have moved', async () => {
    await open(AT, ROWS);
    document.dispatchEvent(new Event('wheel'));
    scrolled.length = 0;
    await router.push('/uitgaande-post/wacht');
    await router.push(AT);
    await flushPromises();
    expect(marked()).toEqual(['gestopt']);
    expect(scrolled).toEqual([]);
  });

  it('keeps the place of the reader after a reload', async () => {
    await open(AT, ROWS);
    wrapper.unmount();
    scrolled.length = 0;
    await open(AT, ROWS);
    expect(marked()).toEqual(['gestopt']);
    expect(scrolled).toEqual([]);
    expect(document.activeElement).toBe(document.body);
  });

  it.each(['/uitgaande-post/mislukt', '/uitgaande-post/mislukt?bericht=weg'])('marks nothing for %s', async (at) => {
    await open(at, ROWS);
    expect(marked()).toEqual([]);
    expect(wrapper.find('[tabindex]').exists()).toBe(false);
    expect(scrolled).toEqual([]);
  });
});

describe('UitgaandePost edit', () => {
  async function clickEdit(post: ScheduledPost) {
    await open('/uitgaande-post/wacht', [post]);
    await wrapper.find('button.edit').trigger('click');
    await vi.dynamicImportSettled();
    await flushPromises();
  }

  it.each([
    ['new message', { card_id: null, channel_id: 'chan-1' }],
    ['Postvak reply', { card_id: null, channel_id: 'chan-1', root_id: 'root-1' }],
    ['card row', { card_id: 'card-1' }],
  ])('opens the edit dialog on a %s without cancelling it or opening a card', async (_, overrides) => {
    const post = makePost(overrides);
    await clickEdit(post);
    expect(wrapper.findComponent({ name: 'ScheduledPostEditDialog' }).props('post')).toEqual(post);
    expect(cancelMutate).not.toHaveBeenCalled();
    expect(path()).toBe('/uitgaande-post/wacht');
  });

  it('closing the dialog unmounts it', async () => {
    await clickEdit(makePost());
    const dialog = wrapper.findComponent({ name: 'ScheduledPostEditDialog' });
    (dialog.props('onClose') as () => void)();
    await flushPromises();
    expect(wrapper.findComponent({ name: 'ScheduledPostEditDialog' }).exists()).toBe(false);
  });

  it('the dialog goes with the category it was opened in', async () => {
    await clickEdit(makePost());
    await router.push('/uitgaande-post/mislukt');
    await flushPromises();
    expect(wrapper.findComponent({ name: 'ScheduledPostEditDialog' }).exists()).toBe(false);
  });
});

describe('UitgaandePost message of a stopped post', () => {
  async function takeBack(category: string) {
    await open(`/uitgaande-post/${category}`, ROWS);
    wrapper.getComponent({ name: 'QueuedRow' }).vm.$emit('open');
  }

  it.each([['mislukt', 'Mislukt'], ['verzonden', 'Verzonden']] as const)('opens from %s on a page of its own, with the way back', async (category, text) => {
    await takeBack(category);
    openCard('card-1');
    await flushPromises();
    expect(path()).toBe(`/uitgaande-post/${category}/card-1`);
    expect(wrapper.getComponent({ name: 'CardPage' }).props())
      .toMatchObject({ cardId: 'card-1', parent: { text, to: outboxRoute(category) } });
    expect(current()).toBe(`/uitgaande-post/${category}`);
  });

  it.each(['/', '/uitgaande-post/verzonden'])('does not take the reader back from %s', async (elsewhere) => {
    await takeBack('mislukt');
    await router.push(elsewhere);
    openCard('card-1');
    await flushPromises();
    expect(path()).toBe(elsewhere);
  });
});
