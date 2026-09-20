// j/k stepping: the modal owns these keys itself (the document dispatcher in
// shortcuts.ts refuses while an overlay is open), reading the group order
// from useCardKeyboardNav's activeNav singleton via getAdjacentCardInGroup.
import { mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { computed, defineComponent, h, ref } from 'vue';

import type { Card, CardContent, MattermostSourceData } from '../../types/api';
import { setShortcutsEnabled } from '../../lib/shortcuts';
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

// Tracks every ReplyComposer setup() call, so tests can tell a keyed
// remount (a fresh entry, old cardId frozen forever) apart from a plain prop
// update on the same instance (one entry whose cardId would just change).
const replyComposerMounts: string[] = [];
// 'r' key test: proves CardDetailsModal calls the composer's own exposed
// focus() at the right time. Real DOM focus landing on the actual ProseMirror
// node (not a wrapper) is proven separately, without this mock, in
// MessageEditor.focus.integration.test.ts.
const replyComposerFocusSpy = vi.fn();
// Section-header test: the real destination ref, exposed the same way
// ReplyComposer exposes its own, so CardDetailsModal's computed header
// label can be exercised without re-implementing the composer.
const replyComposerDestination = ref<'thread' | 'channel'>('thread');
vi.mock('../composer/ReplyComposer.vue', () => ({
  default: defineComponent({
    name: 'ReplyComposer',
    props: ['target', 'disabled', 'hintActive', 'hintText', 'hintSupportingText'],
    setup(props, { expose }) {
      // The target's key is `card:<id>`; the tests track the card itself.
      const cardId = (props.target as { key: string }).key.replace(/^card:/, '');
      replyComposerMounts.push(cardId);
      expose({ focus: replyComposerFocusSpy, destination: replyComposerDestination });
      return () =>
        h('div', { 'data-testid': 'reply-composer', 'data-card-id': cardId }, [
          h('textarea', { 'data-testid': 'reply-input' }),
        ]);
    },
  }),
}));
vi.mock('../composer/ReactionBar.vue', () => ({
  default: { name: 'ReactionBar', template: '<div />' },
}));
vi.mock('./CardActions.vue', () => ({ default: { name: 'CardActions', template: '<div />' } }));
// Stub for both panels the modal renders (channel context and thread-only
// mode); the testid tracks the 'thread' mode specifically since that is what
// the stepping tests below assert on.
// `showsSavedMessage` is the panel's report that it draws the saved message
// itself; the modal hides its own copy on it. Tests set it before mounting.
const { panel } = vi.hoisted(() => ({ panel: { showsSavedMessage: true } }));
vi.mock('./ChannelContextView.vue', () => ({
  default: defineComponent({
    name: 'ChannelContextView',
    props: ['mode'],
    emits: ['showsSavedMessage'],
    setup(props, { emit }) {
      emit('showsSavedMessage', panel.showsSavedMessage);
      return () =>
        h('div', {
          'data-testid': props.mode === 'thread' ? 'thread-view' : 'context-view',
          style: 'height: 2000px',
        });
    },
  }),
}));
// Same mount-tracking idiom as ReplyComposer above, for the same reason:
// prove the :key="card.id" on NotesEditor is real.
const notesEditorMounts: string[] = [];
vi.mock('./NotesEditor.vue', () => ({
  default: defineComponent({
    name: 'NotesEditor',
    props: ['value', 'cardId', 'onSave', 'error'],
    setup(props) {
      notesEditorMounts.push(props.cardId);
      return () => h('textarea', { 'data-testid': 'notes-input', 'data-card-id': props.cardId });
    },
  }),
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

// Group order comes from the module-level activeNav singleton (the list
// stays mounted behind the modal in the real app). Mount a minimal host that
// registers it via useCardKeyboardNav, same as the real card list would.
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

describe('CardDetailsModal j/k stepping', () => {
  afterEach(() => {
    setShortcutsEnabled(true);
    document.body.innerHTML = '';
    replyComposerMounts.length = 0;
    notesEditorMounts.length = 0;
    replyComposerFocusSpy.mockClear();
  });

  it('j steps to the next card in the same group', async () => {
    const listWrapper = mount(ListHost, { attachTo: document.body });
    const wrapper = mount(CardDetailsModal, {
      props: { card: makeCard('card-2'), onClose: vi.fn() },
      attachTo: document.body,
    });
    await Promise.resolve();

    press('j');
    expect(wrapper.emitted('step')).toEqual([['card-3']]);

    wrapper.unmount();
    listWrapper.unmount();
  });

  it('k steps to the previous card in the same group', async () => {
    const listWrapper = mount(ListHost, { attachTo: document.body });
    const wrapper = mount(CardDetailsModal, {
      props: { card: makeCard('card-2'), onClose: vi.fn() },
      attachTo: document.body,
    });
    await Promise.resolve();

    press('k');
    expect(wrapper.emitted('step')).toEqual([['card-1']]);

    wrapper.unmount();
    listWrapper.unmount();
  });

  it('j does nothing at the last card of the group (no wrap)', async () => {
    const listWrapper = mount(ListHost, { attachTo: document.body });
    const wrapper = mount(CardDetailsModal, {
      props: { card: makeCard('card-3'), onClose: vi.fn() },
      attachTo: document.body,
    });
    await Promise.resolve();

    press('j');
    expect(wrapper.emitted('step')).toBeUndefined();

    wrapper.unmount();
    listWrapper.unmount();
  });

  it('j does nothing while the caret is in the reply editor', async () => {
    const listWrapper = mount(ListHost, { attachTo: document.body });
    const wrapper = mount(CardDetailsModal, {
      props: { card: makeCard('card-2'), onClose: vi.fn() },
      attachTo: document.body,
    });
    await Promise.resolve();

    const replyInput = wrapper.get('[data-testid="reply-input"]').element;
    press('j', replyInput);
    expect(wrapper.emitted('step')).toBeUndefined();

    wrapper.unmount();
    listWrapper.unmount();
  });

  it('j does nothing while the caret is in the notes editor', async () => {
    const listWrapper = mount(ListHost, { attachTo: document.body });
    const wrapper = mount(CardDetailsModal, {
      props: { card: makeCard('card-2', { notes: 'existing note' }), onClose: vi.fn() },
      attachTo: document.body,
    });
    await Promise.resolve();

    const notesInput = wrapper.get('[data-testid="notes-input"]').element;
    press('j', notesInput);
    expect(wrapper.emitted('step')).toBeUndefined();

    wrapper.unmount();
    listWrapper.unmount();
  });

  it('j does nothing while shortcuts are disabled', async () => {
    const listWrapper = mount(ListHost, { attachTo: document.body });
    const wrapper = mount(CardDetailsModal, {
      props: { card: makeCard('card-2'), onClose: vi.fn() },
      attachTo: document.body,
    });
    await Promise.resolve();

    setShortcutsEnabled(false);
    press('j');
    expect(wrapper.emitted('step')).toBeUndefined();

    wrapper.unmount();
    listWrapper.unmount();
  });

  it('leaves ArrowDown/ArrowUp alone so they keep scrolling the thread', async () => {
    const listWrapper = mount(ListHost, { attachTo: document.body });
    const wrapper = mount(CardDetailsModal, {
      props: { card: makeCard('card-2'), onClose: vi.fn() },
      attachTo: document.body,
    });
    await Promise.resolve();

    const downEvent = press('ArrowDown');
    const upEvent = press('ArrowUp');
    expect(wrapper.emitted('step')).toBeUndefined();
    expect(downEvent.defaultPrevented).toBe(false);
    expect(upEvent.defaultPrevented).toBe(false);

    wrapper.unmount();
    listWrapper.unmount();
  });
});

describe('CardDetailsModal per-card state on step (fix round 1)', () => {
  afterEach(() => {
    setShortcutsEnabled(true);
    document.body.innerHTML = '';
    replyComposerMounts.length = 0;
    notesEditorMounts.length = 0;
    replyComposerFocusSpy.mockClear();
  });

  // The route (NogTeDoen.vue/ReadingList.vue) reacts to the emitted 'step' by
  // calling openCard(id), which changes the `card` prop on the SAME modal
  // instance (no :key on CardDetailsModal itself). This helper does that
  // swap directly, the same way the real route would after `@step="openCard"`.
  async function step(wrapper: ReturnType<typeof mount>, nextCard: Card) {
    await wrapper.setProps({ card: nextCard });
  }

  it('stepping remounts ReplyComposer for the new card instead of reusing the old instance', async () => {
    const listWrapper = mount(ListHost, { attachTo: document.body });
    const wrapper = mount(CardDetailsModal, {
      props: { card: makeCard('card-2'), onClose: vi.fn() },
      attachTo: document.body,
    });
    await Promise.resolve();
    expect(replyComposerMounts).toEqual(['card-2']);

    await step(wrapper, makeCard('card-3'));
    // A second setup() call (not just a prop update on the first) proves the
    // :key="card.id" actually forces a fresh instance.
    expect(replyComposerMounts).toEqual(['card-2', 'card-3']);
    expect(wrapper.get('[data-testid="reply-composer"]').attributes('data-card-id')).toBe('card-3');

    wrapper.unmount();
    listWrapper.unmount();
  });

  it('stepping remounts NotesEditor for the new card instead of reusing the old instance', async () => {
    const listWrapper = mount(ListHost, { attachTo: document.body });
    const wrapper = mount(CardDetailsModal, {
      props: { card: makeCard('card-2', { notes: 'notes for card 2' }), onClose: vi.fn() },
      attachTo: document.body,
    });
    await Promise.resolve();
    expect(notesEditorMounts).toEqual(['card-2']);

    await step(wrapper, makeCard('card-3', { notes: 'notes for card 3' }));
    expect(notesEditorMounts).toEqual(['card-2', 'card-3']);
    expect(wrapper.get('[data-testid="notes-input"]').attributes('data-card-id')).toBe('card-3');

    wrapper.unmount();
    listWrapper.unmount();
  });

  it('stepping closes an open thread instead of showing the previous card\'s thread', async () => {
    const listWrapper = mount(ListHost, { attachTo: document.body });
    const wrapper = mount(CardDetailsModal, {
      props: {
        card: makeCard('card-2', {}, makeContent({ reply_count: 2 })),
        onClose: vi.fn(),
      },
      attachTo: document.body,
    });
    await Promise.resolve();

    // Two toggle buttons exist (channel context, thread); target the thread
    // one specifically rather than the first button[aria-expanded].
    const threadButton = () =>
      wrapper.findAll('button[aria-expanded]').find((b) => b.text().includes('thread'))!;

    await threadButton().trigger('click');
    expect(wrapper.find('[data-testid="thread-view"]').exists()).toBe(true);

    await step(wrapper, makeCard('card-3', {}, makeContent({ reply_count: 2 })));

    expect(wrapper.find('[data-testid="thread-view"]').exists()).toBe(false);
    expect(threadButton().attributes('aria-expanded')).toBe('false');

    wrapper.unmount();
    listWrapper.unmount();
  });

  it('stepping scrolls the modal body back to the top', async () => {
    const scrollSpy = vi.fn();
    const originalScrollTo = HTMLElement.prototype.scrollTo;
    HTMLElement.prototype.scrollTo = scrollSpy;
    try {
      const listWrapper = mount(ListHost, { attachTo: document.body });
      const wrapper = mount(CardDetailsModal, {
        props: { card: makeCard('card-2'), onClose: vi.fn() },
        attachTo: document.body,
      });
      await Promise.resolve();
      scrollSpy.mockClear(); // drop any scroll calls from initial mount/open

      await step(wrapper, makeCard('card-3'));
      expect(scrollSpy).toHaveBeenCalledWith({ top: 0 });

      wrapper.unmount();
      listWrapper.unmount();
    } finally {
      HTMLElement.prototype.scrollTo = originalScrollTo;
    }
  });

  it('does not step while a nested overlay (e.g. the image lightbox) is open on top of the modal', async () => {
    const listWrapper = mount(ListHost, { attachTo: document.body });
    const wrapper = mount(CardDetailsModal, {
      props: { card: makeCard('card-2'), onClose: vi.fn() },
      attachTo: document.body,
    });
    await Promise.resolve();

    // Real ImageLightbox always renders role="dialog" aria-modal="true" - the
    // real overlay stub here would work the same way isNestedOverlayOpen()
    // detects it in the browser.
    const overlay = document.createElement('div');
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    document.body.appendChild(overlay);

    press('j');
    expect(wrapper.emitted('step')).toBeUndefined();

    overlay.remove();
    wrapper.unmount();
    listWrapper.unmount();
  });
});

// The card is already open here, unlike the CardRow 'r' path (requestReplyFocus
// + consumeReplyFocus), so this is a direct call, not the one-shot request
// store. See CardDetailsModal.replyFocus.test.ts for that other path.
describe('CardDetailsModal reply-focus key (r)', () => {
  afterEach(() => {
    setShortcutsEnabled(true);
    document.body.innerHTML = '';
    replyComposerMounts.length = 0;
    notesEditorMounts.length = 0;
    replyComposerFocusSpy.mockClear();
  });

  it('r focuses the reply composer while the card is already open', async () => {
    const wrapper = mount(CardDetailsModal, {
      props: { card: makeCard('card-2'), onClose: vi.fn() },
      attachTo: document.body,
    });
    await Promise.resolve();

    press('r');
    expect(replyComposerFocusSpy).toHaveBeenCalledOnce();

    wrapper.unmount();
  });

  it('r does nothing while the caret is already in an editor', async () => {
    const wrapper = mount(CardDetailsModal, {
      props: { card: makeCard('card-2'), onClose: vi.fn() },
      attachTo: document.body,
    });
    await Promise.resolve();

    const replyInput = wrapper.get('[data-testid="reply-input"]').element;
    press('r', replyInput);
    expect(replyComposerFocusSpy).not.toHaveBeenCalled();

    wrapper.unmount();
  });

  it('r does nothing while shortcuts are disabled', async () => {
    const wrapper = mount(CardDetailsModal, {
      props: { card: makeCard('card-2'), onClose: vi.fn() },
      attachTo: document.body,
    });
    await Promise.resolve();

    setShortcutsEnabled(false);
    press('r');
    expect(replyComposerFocusSpy).not.toHaveBeenCalled();

    wrapper.unmount();
  });
});

// The header used to read "Antwoord in thread" no matter what the primary
// button said ("Verzend in kanaal" once channel was picked) - it must follow
// the composer's own destination instead of contradicting it.
describe('CardDetailsModal reply section header', () => {
  afterEach(() => {
    replyComposerDestination.value = 'thread';
    document.body.innerHTML = '';
  });

  it('reads "Antwoord in thread" for the thread destination', () => {
    const wrapper = mount(CardDetailsModal, {
      props: { card: makeCard('card-2'), onClose: vi.fn() },
      attachTo: document.body,
    });

    expect(wrapper.find('h3').text()).toBe('Antwoord in thread');
    wrapper.unmount();
  });

  it('follows the destination to the channel, using the same channel label as the destination menu', async () => {
    const wrapper = mount(CardDetailsModal, {
      props: {
        card: makeCard('card-2', {}, makeContent({ channel_display_name: 'Koffiehoek' })),
        onClose: vi.fn(),
      },
      attachTo: document.body,
    });

    replyComposerDestination.value = 'channel';
    await wrapper.vm.$nextTick();

    expect(wrapper.find('h3').text()).toBe('Nieuw bericht in kanaal Koffiehoek');
    wrapper.unmount();
  });

  // The channel name lives on the content, the slug on the card: the header
  // must name the channel even before the content query answers.
  it('names the channel from the card slug while the content is missing', async () => {
    const wrapper = mount(CardDetailsModal, {
      props: {
        card: makeCard('card-2', { source_data: makeSourceData({ channel_name: 'koffie' }) }, null),
        onClose: vi.fn(),
      },
      attachTo: document.body,
    });

    replyComposerDestination.value = 'channel';
    await wrapper.vm.$nextTick();

    expect(wrapper.find('h3').text()).toBe('Nieuw bericht in kanaal koffie');
    wrapper.unmount();
  });
});

describe('CardDetailsModal keeps the message while a panel is still loading', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    panel.showsSavedMessage = true;
  });

  async function openContext(wrapper: ReturnType<typeof mount>) {
    const btn = wrapper
      .findAll('button')
      .find((b) => b.text().includes('Toon eerdere en latere berichten'));
    await btn!.trigger('click');
  }

  // The saved message is already in hand: hiding it on a panel that has not
  // drawn it yet leaves the reader staring at a spinner instead.
  it('keeps its own copy while the panel reports it does not carry the message', async () => {
    panel.showsSavedMessage = false;
    const wrapper = mount(CardDetailsModal, {
      props: { card: makeCard('card-1'), onClose: vi.fn() },
      attachTo: document.body,
    });

    await openContext(wrapper);

    expect(wrapper.find('[data-testid="context-view"]').exists()).toBe(true);
    expect(wrapper.text()).toContain('hello');
    wrapper.unmount();
  });

  it('drops its own copy once the panel draws the message itself', async () => {
    panel.showsSavedMessage = true;
    const wrapper = mount(CardDetailsModal, {
      props: { card: makeCard('card-1'), onClose: vi.fn() },
      attachTo: document.body,
    });

    // Visible first, or "not there" would pass on any other breakage.
    expect(wrapper.text()).toContain('hello');
    await openContext(wrapper);

    expect(wrapper.find('[data-testid="context-view"]').exists()).toBe(true);
    expect(wrapper.text()).not.toContain('hello');
    wrapper.unmount();
  });
});
