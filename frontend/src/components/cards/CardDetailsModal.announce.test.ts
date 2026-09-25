// j/k (and v/l/w/b advancing) swap the whole dialog content in place; only
// the aria-label changes, which an open dialog does not announce on its own.
// This suite checks the polite live-region announcement fired on an actual
// step, reusing the same CardActions/child mocks as
// CardDetailsModal.statusKeys.test.ts.
import { mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { computed, defineComponent, h, ref } from 'vue';

import type { Card, CardContent, MattermostSourceData } from '../../types/api';
import { setShortcutsEnabled } from '../../lib/shortcuts';
import { _resetStatusNotificationForTests } from '../../lib/statusNotification';
import { useCardKeyboardNav, type CardNavGroup } from '../../composables/useCardKeyboardNav';

vi.mock('../../api/hooks', () => ({
  useSettings: () => ({ data: computed(() => ({ open_links_in_desktop_app: false })) }),
  useThread: () => ({ data: ref(null) }),
  useUpdateNotes: () => ({ mutate: vi.fn(), error: ref(null) }),
  useAccounts: () => ({ data: computed(() => ({ accounts: [] })), isLoading: ref(false) }),
}));
vi.mock('../../api/mentions', () => ({
  useResolvedMentions: () => ({ data: { value: {} } }),
}));
// One content lookup for the whole suite: cards fill CONTENT before mounting,
// so the modal renders as if the bulk query had already answered.
const { CONTENT } = vi.hoisted(() => ({ CONTENT: new Map<string, unknown>() }));
vi.mock('../../api/cardContent', async () => {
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

vi.mock('../composer/ReplyComposer.vue', () => ({
  default: defineComponent({
    name: 'ReplyComposer',
    props: ['cardId', 'cardTrack', 'accountId', 'disabled', 'hintActive', 'hintText', 'hintSupportingText'],
    setup(_props, { expose }) {
      expose({ focus: vi.fn() });
      return () => h('div');
    },
  }),
}));
vi.mock('../composer/ReactionBar.vue', () => ({ default: { name: 'ReactionBar', template: '<div />' } }));
vi.mock('./CardActions.vue', () => ({
  default: defineComponent({
    name: 'CardActions',
    props: ['card', 'showNotes', 'onToggleNotes', 'onCompleted'],
    setup(_props, { expose }) {
      expose({
        runComplete: () => true,
        runBacklog: () => true,
        runDoeNu: () => true,
        runSwitchTrack: () => true,
        runOpenBubble: () => true,
      });
      return () => h('div');
    },
  }),
}));
vi.mock('./ThreadView.vue', () => ({ default: { name: 'ThreadView', template: '<div />' } }));
vi.mock('./NotesEditor.vue', () => ({
  default: { name: 'NotesEditor', props: ['value', 'cardId', 'onSave', 'error'], template: '<div />' },
}));
vi.mock('./MmSourceBreadcrumb.vue', () => ({ default: { name: 'MmSourceBreadcrumb', template: '<div />' } }));
vi.mock('../attachments/AttachmentPreview.vue', () => ({ default: { name: 'AttachmentPreview', template: '<div />' } }));
vi.mock('./ImageLightbox.vue', () => ({ default: { name: 'ImageLightbox', template: '<div />' } }));
vi.mock('./MentionProfilePopover.vue', () => ({ default: { name: 'MentionProfilePopover', template: '<div />' } }));
vi.mock('../hints/Hint.vue', () => ({
  default: defineComponent({ name: 'Hint', setup(_props, { slots }) { return () => slots.default?.(); } }),
}));

import CardDetailsModal from './CardDetailsModal.vue';

function makeSourceData(overrides: Partial<MattermostSourceData> = {}): MattermostSourceData {
  return {
    post_id: 'p1',
    channel_id: 'c1',
    channel_name: 'general',
    permalink: 'https://mm.example.com/team/pl/p1',
    thread_root_id: null,
    ...overrides,
  };
}

function makeContent(overrides: Partial<CardContent> = {}): CardContent {
  return {
    post_id: 'p1',
    message: 'hello',
    author_id: 'u1',
    author_username: 'sam',
    author_display_name: 'Sam Example',
    author_avatar_version: 0,
    channel_display_name: '',
    channel_type: 'O',
    team_name: 'team',
    posted_at: '2026-04-27T00:00:00Z',
    reply_count: 0,
    attachments: [],
    ...overrides,
  };
}

function makeCard(
  id: string,
  overrides: Partial<Card> = {},
  content: CardContent | null = makeContent(),
): Card {
  CONTENT.set(id, content);
  return {
    id,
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
    source_data: makeSourceData(overrides.source_data ? {} : undefined),
    notes: null,
    ...overrides,
  } as Card;
}

const GROUPS: CardNavGroup[] = [{ cardIds: ['card-1', 'card-2', 'card-3'] }];

const ListHost = defineComponent({
  setup() {
    const container = ref<HTMLElement | null>(null);
    useCardKeyboardNav({ containerRef: container, getGroups: () => GROUPS });
    return () => h('div', { ref: container });
  },
});

function press(key: string, target: EventTarget = document) {
  target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
}

function liveText(): string {
  return document.getElementById('waggle-live')?.textContent ?? '';
}

describe('CardDetailsModal step announcement', () => {
  afterEach(() => {
    setShortcutsEnabled(true);
    document.body.innerHTML = '';
    _resetStatusNotificationForTests();
  });

  function setup(card: Card) {
    const listWrapper = mount(ListHost, { attachTo: document.body });
    const live = document.createElement('div');
    live.id = 'waggle-live';
    document.body.appendChild(live);
    const wrapper = mount(CardDetailsModal, { props: { card, onClose: vi.fn() }, attachTo: document.body });
    return { listWrapper, wrapper, live };
  }

  it('does not announce anything on the initial open', async () => {
    const { wrapper, listWrapper } = setup(makeCard('card-2'));
    await Promise.resolve();
    await new Promise((r) => requestAnimationFrame(r));

    expect(liveText()).toBe('');

    wrapper.unmount();
    listWrapper.unmount();
  });

  it('announces the author and channel of the destination card on j', async () => {
    const { wrapper, listWrapper } = setup(makeCard('card-2'));
    await Promise.resolve();

    press('j');
    await wrapper.setProps({
      card: makeCard(
        'card-3',
        { source_data: makeSourceData({ channel_name: 'devops' }) },
        makeContent({ author_display_name: 'Noor' }),
      ),
    });
    await new Promise((r) => requestAnimationFrame(r));

    expect(liveText()).toBe('Kaart van Noor in devops');

    wrapper.unmount();
    listWrapper.unmount();
  });

  it('does not announce when a step is refused at the group edge', async () => {
    const { wrapper, listWrapper } = setup(makeCard('card-1'));
    await Promise.resolve();

    press('k');
    await new Promise((r) => requestAnimationFrame(r));

    expect(liveText()).toBe('');

    wrapper.unmount();
    listWrapper.unmount();
  });

  it('announces on an action key (v) that advances to the next card', async () => {
    const { wrapper, listWrapper } = setup(makeCard('card-2'));
    await Promise.resolve();

    press('v');
    await wrapper.setProps({
      card: makeCard(
        'card-3',
        { source_data: makeSourceData({ channel_name: 'devops' }) },
        makeContent({ author_display_name: 'Noor' }),
      ),
    });
    await new Promise((r) => requestAnimationFrame(r));

    expect(liveText()).toBe('Kaart van Noor in devops');

    wrapper.unmount();
    listWrapper.unmount();
  });
});
