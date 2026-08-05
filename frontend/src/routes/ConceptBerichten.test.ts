import { ref } from 'vue';
import { mount, flushPromises } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DISCARD_UNDO_WINDOW_MS, discardKeyFor } from '../lib/delayedDiscard';
import { _resetPendingDraftsForTests } from '../lib/pendingDrafts';
import { toastBus, useToastList } from '../components/toast';
import { useComposer } from '../stores/composer';
import type { Draft } from '../types/api';

vi.mock('../components/topnav/TopNav.vue', () => ({
  default: { name: 'TopNav', props: ['showSearch'], template: '<div />' },
}));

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

vi.mock('../api/hooks', () => ({
  useAccounts: vi.fn(() => ({ data: ref({ accounts: [] }), isLoading: ref(false) })),
  useCards: vi.fn(() => ({ data: ref({ items: [], total: 0, has_more: false }), isLoading: ref(false) })),
  useReadingList: vi.fn(() => ({ data: ref({ items: [], total: 0, has_more: false }), isLoading: ref(false) })),
  useSettings: vi.fn(() => ({ data: ref({ open_links_in_desktop_app: false }), isLoading: ref(false) })),
}));

const deleteCardDraftMutateAsync = vi.fn();
const deleteNewMessageDraftMutateAsync = vi.fn();
const draftsData = ref<{ items: Draft[] }>({ items: [] });

vi.mock('../api/outgoingPosts', () => ({
  useDrafts: vi.fn(() => ({ data: draftsData, isLoading: ref(false), isError: ref(false) })),
  useDeleteDraft: vi.fn(() => ({ mutateAsync: deleteCardDraftMutateAsync })),
  useDeleteNewMessageDraft: vi.fn(() => ({ mutateAsync: deleteNewMessageDraftMutateAsync })),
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

describe('ConceptBerichten discard', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    _resetPendingDraftsForTests();
    toastBus.clear();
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
    const toast = useToastList().value.find((t) => t.id === `discard-${key}`);
    toast?.onAction?.();
    await wrapper.vm.$nextTick();

    expect(wrapper.text()).toContain('Antwoord-tekst');
    await vi.advanceTimersByTimeAsync(DISCARD_UNDO_WINDOW_MS * 2);
    await flushPromises();
    expect(deleteCardDraftMutateAsync).not.toHaveBeenCalled();
  });
});
