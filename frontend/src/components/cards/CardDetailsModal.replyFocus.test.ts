// Wiring test for the 'r' shortcut's second half: CardDetailsModal consumes
// the pending reply-focus request on mount and calls the real focus() it
// exposes on ReplyComposer. Whether focus then lands on the editable rather
// than on a wrapper cannot be tested here - the editor element does not boot
// in happy-dom - so that half lives in tests/e2e/shortcuts.spec.ts ("r opens
// the card ready to reply, with real keyboard focus in the editor"), with
// ReplyComposer's own 'exposes focus()' covering the delegation. This file
// only proves CardDetailsModal calls it
// at the right time, for the right card.
import { mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { computed, defineComponent, h, ref } from 'vue';

import type { Card, CardContent, MattermostSourceData } from '../../types/api';
import { _resetReplyFocusForTests, requestReplyFocus } from '../../stores/replyFocus';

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

const { replyComposerFocus } = vi.hoisted(() => ({ replyComposerFocus: vi.fn() }));
vi.mock('../composer/ReplyComposer.vue', () => ({
  default: defineComponent({
    name: 'ReplyComposer',
    props: ['cardId', 'cardTrack', 'accountId', 'disabled', 'hintActive', 'hintText', 'hintSupportingText'],
    setup(_props, { expose }) {
      expose({ focus: replyComposerFocus });
      return () => h('div', { 'data-testid': 'reply-composer' });
    },
  }),
}));
vi.mock('../composer/ReactionBar.vue', () => ({
  default: { name: 'ReactionBar', template: '<div />' },
}));
vi.mock('./CardActions.vue', () => ({ default: { name: 'CardActions', template: '<div />' } }));
vi.mock('./ThreadView.vue', () => ({ default: { name: 'ThreadView', template: '<div />' } }));
vi.mock('./NotesEditor.vue', () => ({ default: { name: 'NotesEditor', template: '<div />' } }));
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
    track: 'inbox',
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

describe('CardDetailsModal reply focus', () => {
  afterEach(() => {
    _resetReplyFocusForTests();
    replyComposerFocus.mockClear();
  });

  it('focuses the reply composer on mount when a reply-focus request is pending for this card', async () => {
    requestReplyFocus('card-1');
    mount(CardDetailsModal, {
      props: { card: makeCard('card-1'), onClose: vi.fn() },
    });
    await Promise.resolve();
    expect(replyComposerFocus).toHaveBeenCalledOnce();
  });

  it('does not focus when no request is pending', async () => {
    mount(CardDetailsModal, {
      props: { card: makeCard('card-1'), onClose: vi.fn() },
    });
    await Promise.resolve();
    expect(replyComposerFocus).not.toHaveBeenCalled();
  });

  it('does not focus when the pending request is for a different card', async () => {
    requestReplyFocus('card-2');
    mount(CardDetailsModal, {
      props: { card: makeCard('card-1'), onClose: vi.fn() },
    });
    await Promise.resolve();
    expect(replyComposerFocus).not.toHaveBeenCalled();
  });
});
