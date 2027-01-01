import { ref } from 'vue';
import { mount, flushPromises } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DISCARD_UNDO_WINDOW_MS, discardKeyFor } from '../lib/delayedDiscard';
import { _resetPendingDraftsForTests } from '../lib/pendingDrafts';
import { notificationBus, useNotificationList } from '../components/notifications';
import { useComposer } from '../stores/composer';
import { setSideBySide } from '../stores/menuPanel';
import type { Card, CardContent, Draft } from '../types/api';

const { route, replace } = vi.hoisted(() => ({
  route: { query: {} as Record<string, string> },
  replace: vi.fn(),
}));
vi.mock('vue-router', () => ({ useRoute: () => route, useRouter: () => ({ replace }) }));

vi.mock('../composables/useStepUp', () => ({ useStepUp: () => vi.fn() }));

// CardDetailsModal is async; selected stays null in every test so it never
// mounts, but the dynamic import must still resolve.
vi.mock('../components/cards/CardDetailsModal.vue', () => ({
  default: { name: 'CardDetailsModal', props: ['card'], emits: ['close'], template: '<div />' },
}));

vi.mock('../composables/useSelectedCard', () => ({
  useSelectedCard: vi.fn(() => ({
    selectedId: ref(null),
    selected: ref(null),
    open: openCard,
    close: vi.fn(),
  })),
}));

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

vi.mock('../api/hooks', () => ({
  useAccounts: vi.fn(() => ({ data: ref({ accounts: [] }), isLoading: ref(false) })),
  useCards: vi.fn(() => ({ data: cardsData, isLoading: ref(false) })),
  useReadingList: vi.fn(() => ({ data: ref({ items: [], total: 0, has_more: false }), isLoading: ref(false) })),
  useSettings: vi.fn(() => ({ data: ref({ open_links_in_desktop_app: false }), isLoading: ref(false) })),
}));

// The original message a reply-concept quotes is fetched per card; tests fill
// CONTENT for the cards they care about.
const { CONTENT } = vi.hoisted(() => ({ CONTENT: new Map<string, unknown>() }));
vi.mock('../api/cardContent', async () => {
  const { computed } = await import('vue');
  return {
    useCardsContent: () =>
      computed(() => ({
        content: (id: string) => CONTENT.get(id) ?? undefined,
        isMissing: (id: string) => CONTENT.get(id) === null,
        isLoading: false,
        isError: false,
        isPaused: false,
        refetch: () => {},
      })),
  };
});

const cardsData = ref<{ items: Card[]; total: number; has_more: boolean }>({
  items: [],
  total: 0,
  has_more: false,
});

const deleteCardDraftMutateAsync = vi.fn();
const deleteNewMessageDraftMutateAsync = vi.fn();
const deletePostvakReplyDraftMutateAsync = vi.fn();
const draftsFetching = ref(false);
const draftsData = ref<{ items: Draft[] }>({ items: [] });

// The quoted original resolves its mentions; none to resolve here.
vi.mock('../api/mentions', () => ({
  useResolvedMentions: () => ({ data: { value: {} } }),
}));
vi.mock('../api/outgoingPosts', () => ({
  useDrafts: vi.fn(() => ({
    data: draftsData,
    isLoading: ref(false),
    isError: ref(false),
    isSuccess: ref(true),
    isFetching: draftsFetching,
  })),
  useDeleteDraft: vi.fn(() => ({ mutateAsync: deleteCardDraftMutateAsync })),
  useDeleteNewMessageDraft: vi.fn(() => ({ mutateAsync: deleteNewMessageDraftMutateAsync })),
  useDeletePostvakReplyDraft: vi.fn(() => ({ mutateAsync: deletePostvakReplyDraftMutateAsync })),
}));

vi.mock('../components/postvak/PostvakReplyDialog.vue', () => ({
  __esModule: true,
  default: { name: 'PostvakReplyDialog', props: ['draft', 'onClose'], template: '<div />' },
}));

const openCard = vi.fn();

import ConceptBerichten from './ConceptBerichten.vue';

function makeDraft(overrides: Partial<Draft> = {}): Draft {
  return {
    id: 'd1',
    card_id: null,
    content: 'Concept-tekst',
    files: [],
    updated_at: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

const cardDraft = makeDraft({ id: 'd-card', card_id: 'card-1', content: 'Antwoord-tekst' });
const newMessageDraft = makeDraft({
  id: 'd-nm',
  card_id: null,
  content: 'Nieuw-bericht-tekst',
  channel_display_name: 'algemeen',
});

// The menu is beside it, so the page has no button for that.
beforeEach(() => setSideBySide(true));

describe('ConceptBerichten discard', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    _resetPendingDraftsForTests();
    notificationBus.clear();
    openCard.mockClear();
    deleteCardDraftMutateAsync.mockReset().mockResolvedValue(undefined);
    deleteNewMessageDraftMutateAsync.mockReset().mockResolvedValue(undefined);
    draftsData.value = { items: [cardDraft, newMessageDraft] };
    useComposer().close();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('clicking the discard button does not open the row', async () => {
    const wrapper = mount(ConceptBerichten);
    const composer = useComposer();

    // Both rows render an icon-only DiscardButton, in row order (card, then
    // new-message) - no other nldd-icon-button appears on this page.
    const buttons = wrapper.findAll('nldd-icon-button');
    expect(buttons).toHaveLength(2);

    // Card-bound row: clicking discard must not open the card.
    await buttons[0].trigger('click');
    expect(openCard).not.toHaveBeenCalled();

    // New-message row: clicking discard must not open the composer.
    await buttons[1].trigger('click');
    expect(composer.isOpen.value).toBe(false);
    expect(composer.draftId.value).toBe(null);
  });

  it('pressing Enter on the discard button does not also open the row', async () => {
    const wrapper = mount(ConceptBerichten);
    const buttons = wrapper.findAll('nldd-icon-button');

    // The row listens for Enter as well as click, so a keyboard user would
    // otherwise discard the concept and open it in the same keystroke.
    await buttons[0].trigger('keydown', { key: 'Enter' });

    expect(openCard).not.toHaveBeenCalled();
  });

  it('a card-bound row deletes via the card endpoint', async () => {
    const wrapper = mount(ConceptBerichten);
    const buttons = wrapper.findAll('nldd-icon-button');

    await buttons[0].trigger('click');
    await vi.advanceTimersByTimeAsync(DISCARD_UNDO_WINDOW_MS);
    await flushPromises();

    expect(deleteCardDraftMutateAsync).toHaveBeenCalledWith('card-1');
    expect(deleteNewMessageDraftMutateAsync).not.toHaveBeenCalled();
  });

  it('a new-message row deletes via the new-message endpoint', async () => {
    const wrapper = mount(ConceptBerichten);
    const buttons = wrapper.findAll('nldd-icon-button');

    await buttons[1].trigger('click');
    await vi.advanceTimersByTimeAsync(DISCARD_UNDO_WINDOW_MS);
    await flushPromises();

    expect(deleteNewMessageDraftMutateAsync).toHaveBeenCalledWith('d-nm');
    expect(deleteCardDraftMutateAsync).not.toHaveBeenCalled();
  });

  it('the row disappears immediately and returns on undo', async () => {
    const wrapper = mount(ConceptBerichten);
    expect(wrapper.text()).toContain('Antwoord-tekst');

    const buttons = wrapper.findAll('nldd-icon-button');
    await buttons[0].trigger('click');
    await wrapper.vm.$nextTick();
    expect(wrapper.text()).not.toContain('Antwoord-tekst');

    const key = discardKeyFor(cardDraft);
    const notification = useNotificationList().value.find((t) => t.id === `discard-${key}`);
    notification?.onAction?.();
    await wrapper.vm.$nextTick();

    expect(wrapper.text()).toContain('Antwoord-tekst');
    await vi.advanceTimersByTimeAsync(DISCARD_UNDO_WINDOW_MS * 2);
    await flushPromises();
    expect(deleteCardDraftMutateAsync).not.toHaveBeenCalled();
  });
});

function makeCard(overrides: Partial<Card> = {}): Card {
  return {
    id: 'card-1',
    account_id: 'acc-1',
    source: 'mattermost',
    source_id: 'p1',
    track: 'todo',
    position: 100,
    started_at: null,
    completed_at: null,
    bubble_up_at: null,
    is_bubbled: false,
    viewed_at: null,
    cleanup_status: 'not_applicable',
    cleanup_attempts: 0,
    cleanup_last_error: null,
    cleanup_last_attempt_at: null,
    cleanup_scheduled_at: null,
    source_data: {
      post_id: 'p1',
      channel_id: 'c1',
      channel_name: 'town-square',
      permalink: 'https://mm.example.com/team/pl/p1',
      thread_root_id: null,
    },
    notes: '',
    created_at: '2026-04-27T00:00:00Z',
    updated_at: '2026-04-27T00:00:00Z',
    ...overrides,
  };
}

function makeContent(overrides: Partial<CardContent> = {}): CardContent {
  return {
    post_id: 'p1',
    message: 'De oorspronkelijke vraag',
    author_id: 'u1',
    author_username: 'sam',
    author_display_name: 'Sam Example',
    author_avatar_version: 0,
    channel_display_name: 'Town Square',
    channel_type: 'O',
    team_name: 'team',
    posted_at: '2026-04-27T00:00:00Z',
    reply_count: 0,
    attachments: [],
    ...overrides,
  };
}

describe('ConceptBerichten reply context', () => {
  beforeEach(() => {
    _resetPendingDraftsForTests();
    notificationBus.clear();
    CONTENT.clear();
    cardsData.value = { items: [makeCard()], total: 1, has_more: false };
    draftsData.value = { items: [cardDraft] };
  });

  it('quotes the original message and its author once the content lands', () => {
    CONTENT.set('card-1', makeContent());
    const wrapper = mount(ConceptBerichten);

    expect(wrapper.text()).toContain('De oorspronkelijke vraag');
    expect(wrapper.text()).toContain('Sam Example');
    expect(wrapper.find('[aria-label="Concept voor bericht van Sam Example"]').exists()).toBe(true);
  });

  it('still shows the concept itself while the original message is loading', () => {
    const wrapper = mount(ConceptBerichten);

    expect(wrapper.text()).toContain('Antwoord-tekst');
    expect(wrapper.text()).not.toContain('De oorspronkelijke vraag');
  });
});

// A reply typed in the Postvak: no card, but the thread it answers. Its
// message may be read and its row gone, so this page is where it lives on.
describe('ConceptBerichten Postvak reply', () => {
  const replyDraft = makeDraft({
    id: 'd-reply',
    card_id: null,
    content: 'Half antwoord',
    account_id: 'acc-1',
    channel_id: 'chan-1',
    root_id: 'root-1',
    channel_type: 'O',
    channel_display_name: 'Ontwikkeling',
    team_display_name: 'Dev',
  });

  beforeEach(() => {
    vi.useFakeTimers();
    _resetPendingDraftsForTests();
    notificationBus.clear();
    deletePostvakReplyDraftMutateAsync.mockReset().mockResolvedValue(undefined);
    deleteNewMessageDraftMutateAsync.mockReset().mockResolvedValue(undefined);
    draftsData.value = { items: [replyDraft] };
    useComposer().close();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('names the channel it answers in, not a new message', () => {
    const wrapper = mount(ConceptBerichten);

    expect(wrapper.text()).toContain('Antwoord in Ontwikkeling · Dev');
    expect(wrapper.text()).toContain('Half antwoord');
    expect(wrapper.find('[role="article"]').attributes('aria-label')).toBe(
      'Concept: Antwoord in Ontwikkeling · Dev',
    );
  });

  it('opens its thread rather than the new-message composer', async () => {
    const wrapper = mount(ConceptBerichten);

    await wrapper.find('[role="article"]').trigger('click');
    await vi.dynamicImportSettled();
    await flushPromises();

    expect(useComposer().isOpen.value).toBe(false);
    const dialog = wrapper.findComponent({ name: 'PostvakReplyDialog' });
    expect(dialog.exists()).toBe(true);
    expect(dialog.props('draft')).toMatchObject({ id: 'd-reply', root_id: 'root-1' });
  });

  it('is thrown away through its own endpoint', async () => {
    const wrapper = mount(ConceptBerichten);

    await wrapper.find('nldd-icon-button').trigger('click');
    await vi.advanceTimersByTimeAsync(DISCARD_UNDO_WINDOW_MS);
    await flushPromises();

    expect(deletePostvakReplyDraftMutateAsync).toHaveBeenCalledWith('d-reply');
    expect(deleteNewMessageDraftMutateAsync).not.toHaveBeenCalled();
  });
});

describe('ConceptBerichten opened by a link', () => {
  beforeEach(() => {
    _resetPendingDraftsForTests();
    notificationBus.clear();
    replace.mockClear();
    openCard.mockClear();
    useComposer().close();
    draftsFetching.value = false;
    draftsData.value = { items: [cardDraft, newMessageDraft] };
  });

  afterEach(() => {
    route.query = {};
  });

  it('opens a new-message concept in the composer and drops `bericht`', () => {
    route.query = { bericht: 'd-nm' };
    const wrapper = mount(ConceptBerichten);

    expect(useComposer().isOpen.value).toBe(true);
    expect(useComposer().draftId.value).toBe('d-nm');
    expect(replace).toHaveBeenCalledWith({ query: { bericht: undefined } });
    wrapper.unmount();
  });

  it('opens the card of a reply concept', () => {
    route.query = { bericht: 'd-card' };
    const wrapper = mount(ConceptBerichten);

    expect(openCard).toHaveBeenCalledWith('card-1');
    wrapper.unmount();
  });

  it('waits for a fresh list before calling a concept gone', async () => {
    draftsFetching.value = true;
    draftsData.value = { items: [cardDraft] };
    route.query = { bericht: 'd-nm' };
    const wrapper = mount(ConceptBerichten);
    expect(useNotificationList().value).toHaveLength(0);

    draftsData.value = { items: [cardDraft, newMessageDraft] };
    draftsFetching.value = false;
    await flushPromises();
    expect(useComposer().draftId.value).toBe('d-nm');
    expect(useNotificationList().value).toHaveLength(0);
    wrapper.unmount();
  });

  it('says so when the concept is gone', () => {
    route.query = { bericht: 'weg' };
    const wrapper = mount(ConceptBerichten);

    expect(useComposer().isOpen.value).toBe(false);
    expect(useNotificationList().value[0].message).toContain('bestaat niet meer');
    wrapper.unmount();
  });

  it('opens nothing without `bericht`', () => {
    const wrapper = mount(ConceptBerichten);

    expect(useComposer().isOpen.value).toBe(false);
    expect(replace).not.toHaveBeenCalled();
    wrapper.unmount();
  });
});
