// v/l/w/d/b act on the open card via CardActions' own exposed methods; z
// undoes the last status notification. This suite mocks CardActions itself (its own
// mutation/notification/bubble-confirm behavior is covered by CardActions.test.ts)
// so it can assert purely on the modal's orchestration: which method gets
// called, whether the next card is computed before it runs, and whether the
// result is "advance", "stay" or "close".
import { mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { computed, defineComponent, h, ref } from 'vue';

import type { Card, CardContent, MattermostSourceData } from '../../types/api';
import { setShortcutsEnabled } from '../../lib/shortcuts';
import { _resetStatusNotificationForTests, showStatusNotification, undoLatest } from '../../lib/statusNotification';
import { useCardKeyboardNav, type CardNavGroup } from '../../composables/useCardKeyboardNav';
import { ONBOARDING_CARD_ID } from '../../lib/onboardingCard';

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
      return () => h('div', { 'data-testid': 'reply-composer' }, [h('textarea', { 'data-testid': 'reply-input' })]);
    },
  }),
}));
vi.mock('../composer/ReactionBar.vue', () => ({
  default: { name: 'ReactionBar', template: '<div />' },
}));

// Records every call by name/args so a test can assert exactly which
// exposed method the modal invoked, plus lets a test drive the async
// 'runOpenBubble' confirm callback to simulate a confirmed/cancelled popover.
const cardActionsCalls: { name: string; args: unknown[] }[] = [];
const cardActionsResults = {
  runComplete: true,
  runBacklog: true,
  runDoeNu: true,
  runSwitchTrack: true,
  runOpenBubble: true,
};
vi.mock('./CardActions.vue', () => ({
  default: defineComponent({
    name: 'CardActions',
    props: ['card', 'showNotes', 'onToggleNotes', 'onCompleted'],
    setup(_props, { expose }) {
      expose({
        runComplete: () => {
          cardActionsCalls.push({ name: 'runComplete', args: [] });
          return cardActionsResults.runComplete;
        },
        runBacklog: () => {
          cardActionsCalls.push({ name: 'runBacklog', args: [] });
          return cardActionsResults.runBacklog;
        },
        runDoeNu: () => {
          cardActionsCalls.push({ name: 'runDoeNu', args: [] });
          return cardActionsResults.runDoeNu;
        },
        runSwitchTrack: () => {
          cardActionsCalls.push({ name: 'runSwitchTrack', args: [] });
          return cardActionsResults.runSwitchTrack;
        },
        runOpenBubble: (onConfirmed: () => void) => {
          cardActionsCalls.push({ name: 'runOpenBubble', args: [onConfirmed] });
          return cardActionsResults.runOpenBubble;
        },
      });
      return () => h('div');
    },
  }),
}));

vi.mock('./ThreadView.vue', () => ({ default: { name: 'ThreadView', template: '<div />' } }));
vi.mock('./NotesEditor.vue', () => ({
  default: { name: 'NotesEditor', props: ['value', 'cardId', 'onSave', 'error'], template: '<div />' },
}));
vi.mock('./MmSourceBreadcrumb.vue', () => ({
  default: { name: 'MmSourceBreadcrumb', template: '<div />' },
}));
vi.mock('../attachments/AttachmentPreview.vue', () => ({
  default: { name: 'AttachmentPreview', template: '<div />' },
}));
vi.mock('./ImageLightbox.vue', () => ({ default: { name: 'ImageLightbox', template: '<div />' } }));
vi.mock('./MentionProfilePopover.vue', () => ({
  default: { name: 'MentionProfilePopover', template: '<div />' },
}));
vi.mock('../hints/Hint.vue', () => ({
  default: defineComponent({
    name: 'Hint',
    setup(_props, { slots }) {
      return () => slots.default?.();
    },
  }),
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
    source_data: makeSourceData(),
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

function press(key: string, target: EventTarget = document, opts: Partial<KeyboardEventInit> = {}) {
  const ev = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...opts });
  target.dispatchEvent(ev);
  return ev;
}

describe('CardDetailsModal status keys', () => {
  afterEach(() => {
    setShortcutsEnabled(true);
    document.body.innerHTML = '';
    cardActionsCalls.length = 0;
    cardActionsResults.runComplete = true;
    cardActionsResults.runBacklog = true;
    cardActionsResults.runDoeNu = true;
    cardActionsResults.runSwitchTrack = true;
    cardActionsResults.runOpenBubble = true;
    _resetStatusNotificationForTests();
  });

  it('v completes the card and advances to the next card in the pre-mutation group', async () => {
    const listWrapper = mount(ListHost, { attachTo: document.body });
    const wrapper = mount(CardDetailsModal, {
      props: { card: makeCard('card-2'), onClose: vi.fn() },
      attachTo: document.body,
    });
    await Promise.resolve();

    press('v');
    expect(cardActionsCalls).toEqual([{ name: 'runComplete', args: [] }]);
    expect(wrapper.emitted('step')).toEqual([['card-3']]);

    wrapper.unmount();
    listWrapper.unmount();
  });

  it('l moves the card to backlog and advances', async () => {
    const listWrapper = mount(ListHost, { attachTo: document.body });
    const wrapper = mount(CardDetailsModal, {
      props: { card: makeCard('card-2'), onClose: vi.fn() },
      attachTo: document.body,
    });
    await Promise.resolve();

    press('l');
    expect(cardActionsCalls).toEqual([{ name: 'runBacklog', args: [] }]);
    expect(wrapper.emitted('step')).toEqual([['card-3']]);

    wrapper.unmount();
    listWrapper.unmount();
  });

  it('w switches track and advances', async () => {
    const listWrapper = mount(ListHost, { attachTo: document.body });
    const wrapper = mount(CardDetailsModal, {
      props: { card: makeCard('card-2'), onClose: vi.fn() },
      attachTo: document.body,
    });
    await Promise.resolve();

    press('w');
    expect(cardActionsCalls).toEqual([{ name: 'runSwitchTrack', args: [] }]);
    expect(wrapper.emitted('step')).toEqual([['card-3']]);

    wrapper.unmount();
    listWrapper.unmount();
  });

  it('d moves the card to doe-nu and stays on this card (no step, no close)', async () => {
    const listWrapper = mount(ListHost, { attachTo: document.body });
    const onClose = vi.fn();
    const wrapper = mount(CardDetailsModal, {
      props: { card: makeCard('card-2'), onClose },
      attachTo: document.body,
    });
    await Promise.resolve();

    press('d');
    expect(cardActionsCalls).toEqual([{ name: 'runDoeNu', args: [] }]);
    expect(wrapper.emitted('step')).toBeUndefined();
    expect(onClose).not.toHaveBeenCalled();

    wrapper.unmount();
    listWrapper.unmount();
  });

  it('a key that CardActions refuses (button not shown/disabled) does not advance', async () => {
    cardActionsResults.runBacklog = false;
    const listWrapper = mount(ListHost, { attachTo: document.body });
    const wrapper = mount(CardDetailsModal, {
      props: { card: makeCard('card-2'), onClose: vi.fn() },
      attachTo: document.body,
    });
    await Promise.resolve();

    const ev = press('l');
    expect(wrapper.emitted('step')).toBeUndefined();
    expect(ev.defaultPrevented).toBe(false);

    wrapper.unmount();
    listWrapper.unmount();
  });

  it('an advancing key on the last card of the group closes the modal instead of stepping', async () => {
    const listWrapper = mount(ListHost, { attachTo: document.body });
    const onClose = vi.fn();
    const wrapper = mount(CardDetailsModal, {
      props: { card: makeCard('card-3'), onClose },
      attachTo: document.body,
    });
    await Promise.resolve();

    press('v');
    expect(wrapper.emitted('step')).toBeUndefined();
    expect(onClose).toHaveBeenCalledTimes(1);

    wrapper.unmount();
    listWrapper.unmount();
  });

  it('b opens the bubble popover; the callback advances only once invoked (a confirmed time)', async () => {
    const listWrapper = mount(ListHost, { attachTo: document.body });
    const wrapper = mount(CardDetailsModal, {
      props: { card: makeCard('card-2'), onClose: vi.fn() },
      attachTo: document.body,
    });
    await Promise.resolve();

    press('b');
    expect(cardActionsCalls).toHaveLength(1);
    expect(cardActionsCalls[0].name).toBe('runOpenBubble');
    // Not advanced yet - the popover owns the interaction until confirmed.
    expect(wrapper.emitted('step')).toBeUndefined();

    const onConfirmed = cardActionsCalls[0].args[0] as () => void;
    onConfirmed();
    expect(wrapper.emitted('step')).toEqual([['card-3']]);

    wrapper.unmount();
    listWrapper.unmount();
  });

  it('b does not advance when the popover is never confirmed (Escape)', async () => {
    const listWrapper = mount(ListHost, { attachTo: document.body });
    const wrapper = mount(CardDetailsModal, {
      props: { card: makeCard('card-2'), onClose: vi.fn() },
      attachTo: document.body,
    });
    await Promise.resolve();

    press('b');
    // The popover itself handles Escape internally (stopPropagation) and
    // simply never calls the confirm callback - simulate that by just not
    // invoking it.
    expect(wrapper.emitted('step')).toBeUndefined();

    wrapper.unmount();
    listWrapper.unmount();
  });

  it('z undoes the last status notification from inside the open card', async () => {
    const listWrapper = mount(ListHost, { attachTo: document.body });
    const wrapper = mount(CardDetailsModal, {
      props: { card: makeCard('card-2'), onClose: vi.fn() },
      attachTo: document.body,
    });
    await Promise.resolve();

    const undo = vi.fn();
    showStatusNotification({ message: 'Naar backlog', undo });

    const ev = press('z');
    expect(undo).toHaveBeenCalledTimes(1);
    expect(ev.defaultPrevented).toBe(true);

    wrapper.unmount();
    listWrapper.unmount();
  });

  it('z does nothing (and does not preventDefault) when there is no pending undo', async () => {
    const listWrapper = mount(ListHost, { attachTo: document.body });
    const wrapper = mount(CardDetailsModal, {
      props: { card: makeCard('card-2'), onClose: vi.fn() },
      attachTo: document.body,
    });
    await Promise.resolve();

    const ev = press('z');
    expect(ev.defaultPrevented).toBe(false);
    expect(undoLatest()).toBe(false);

    wrapper.unmount();
    listWrapper.unmount();
  });

  it('none of v/l/w/d/b/z fire while the caret is in the reply editor', async () => {
    const listWrapper = mount(ListHost, { attachTo: document.body });
    const wrapper = mount(CardDetailsModal, {
      props: { card: makeCard('card-2'), onClose: vi.fn() },
      attachTo: document.body,
    });
    await Promise.resolve();

    const replyInput = wrapper.get('[data-testid="reply-input"]').element;
    for (const key of ['v', 'l', 'w', 'd', 'b', 'z']) {
      press(key, replyInput);
    }

    expect(cardActionsCalls).toHaveLength(0);
    expect(wrapper.emitted('step')).toBeUndefined();

    wrapper.unmount();
    listWrapper.unmount();
  });

  it('v/l/w/d/b do nothing on the onboarding/demo card', async () => {
    const listWrapper = mount(ListHost, { attachTo: document.body });
    const wrapper = mount(CardDetailsModal, {
      props: { card: makeCard(ONBOARDING_CARD_ID), onClose: vi.fn() },
      attachTo: document.body,
    });
    await Promise.resolve();

    for (const key of ['v', 'l', 'w', 'd', 'b']) {
      press(key);
    }

    expect(cardActionsCalls).toHaveLength(0);
    expect(wrapper.emitted('step')).toBeUndefined();

    wrapper.unmount();
    listWrapper.unmount();
  });
});
