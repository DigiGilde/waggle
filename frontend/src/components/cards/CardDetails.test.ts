import { enableAutoUnmount, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h, nextTick, ref } from 'vue';

import type { CardContentLookup } from '../../api/cardContent';
import {
  runAction, runOpenBubblePopover, runOpenForReply, runStep, runSwitchTrack,
} from '../../lib/cardActionBridge';
import { ONBOARDING_CARD_ID } from '../../lib/onboardingCard';
import { _resetReplyFocusForTests, requestReplyFocus } from '../../stores/replyFocus';
import type { Card, CardContent, MattermostSourceData, OutgoingDestination } from '../../types/api';

// When it holds is for stores/navigation.test.ts.
const isNavigating = ref(false);
vi.mock('../../stores/navigation', () => ({ get isNavigating() { return isNavigating; } }));
vi.mock('../../api/hooks', () => ({
  useThread: () => ({ data: ref(null) }),
  useUpdateNotes: () => ({ mutate: vi.fn(), error: ref(null) }),
}));
vi.mock('../../api/mentions', () => ({
  useResolvedMentions: () => ({ data: { value: {} } }),
}));

// What the composer exposes, so the tests can drive the destination and see
// where focus goes. That focus lands in the editor itself is for
// tests/e2e/shortcuts.spec.ts: the editor does not boot in happy-dom.
const composerFocus = vi.fn();
const composerDestination = ref<OutgoingDestination>('thread');
vi.mock('../composer/ReplyComposer.vue', () => ({
  default: defineComponent({
    name: 'ReplyComposer',
    props: ['target', 'disabled', 'hintActive', 'hintText', 'hintSupportingText'],
    setup(_props, { expose }) {
      expose({ focus: composerFocus, destination: composerDestination });
      return () => h('div');
    },
  }),
}));
vi.mock('../composer/ReactionBar.vue', () => ({ default: { name: 'ReactionBar', template: '<div />' } }));

// Its own mutations, notifications and popover are for CardActions.test.ts.
const actions = vi.hoisted(() => ({
  runComplete: vi.fn(() => true),
  runBacklog: vi.fn(() => true),
  runDoeNu: vi.fn(() => true),
  runSwitchTrack: vi.fn(() => true),
  runOpenBubble: vi.fn((_onConfirmed: () => void) => true),
}));
vi.mock('./CardActions.vue', () => ({
  default: defineComponent({
    name: 'CardActions',
    props: ['card', 'showNotes', 'onToggleNotes', 'onCompleted'],
    setup(_props, { expose }) {
      expose(actions);
      return () => h('div');
    },
  }),
}));

// Whether the panel reports that it draws the saved message itself.
const panel = vi.hoisted(() => ({ showsSavedMessage: true }));
vi.mock('./ChannelContextView.vue', () => ({
  default: defineComponent({
    name: 'ChannelContextView',
    props: ['mode'],
    emits: ['showsSavedMessage'],
    setup(_props, { emit }) {
      emit('showsSavedMessage', panel.showsSavedMessage);
      return () => h('div');
    },
  }),
}));
vi.mock('./NotesEditor.vue', () => ({
  default: { name: 'NotesEditor', props: ['value', 'cardId', 'onSave', 'error'], template: '<div />' },
}));
vi.mock('../attachments/AttachmentPreview.vue', () => ({
  attachmentKind: () => 'image',
  default: { name: 'AttachmentPreview', template: '<div />' },
}));
vi.mock('../messages/MessageOverlays.vue', () => ({ default: { name: 'MessageOverlays', template: '<div />' } }));
vi.mock('../hints/Hint.vue', () => ({
  default: defineComponent({
    name: 'Hint',
    setup(_props, { slots }) {
      return () => slots.default?.();
    },
  }),
}));

import CardDetails from './CardDetails.vue';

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

function makeCard(overrides: Partial<Card> = {}): Card {
  return {
    id: 'card-2',
    account_id: 'acc-1',
    source: 'mattermost',
    source_id: 'p1',
    track: 'todo',
    source_data: makeSourceData(),
    notes: null,
    ...overrides,
  } as Card;
}

interface Options {
  card?: Partial<Card>;
  openAtNotes?: boolean;
  /** `null` for a message Mattermost no longer has. */
  content?: CardContent | null;
}

function mountDetails({ card, openAtNotes, content = makeContent() }: Options = {}) {
  const lookup = {
    content: () => content ?? undefined,
    isMissing: () => content === null,
    isLoading: false,
    isError: false,
    isPaused: false,
    refetch: () => {},
  } as unknown as CardContentLookup;
  return mount(CardDetails, {
    props: { card: makeCard(card), lookup, scheme: 'https', previous: 'card-1', next: 'card-3', openAtNotes },
    attachTo: document.body,
  });
}

enableAutoUnmount(afterEach);
afterEach(() => {
  _resetReplyFocusForTests();
  vi.clearAllMocks();
  composerDestination.value = 'thread';
  panel.showsSavedMessage = true;
  isNavigating.value = false;
});

describe('CardDetails shortcuts', () => {
  it.each([
    ['v', () => runAction('v'), actions.runComplete],
    ['l', () => runAction('l'), actions.runBacklog],
    ['w', () => runSwitchTrack(), actions.runSwitchTrack],
  ])('%s takes the card out of its list and goes on to the next one', (_key, run, action) => {
    const wrapper = mountDetails();
    expect(run()).toBe(true);
    expect(action).toHaveBeenCalledOnce();
    expect(wrapper.emitted('step')).toEqual([['card-3']]);
    expect(wrapper.emitted('close')).toBeUndefined();
  });

  it('closes after the last card of the list', async () => {
    const wrapper = mountDetails();
    await wrapper.setProps({ next: undefined });
    runAction('v');
    expect(wrapper.emitted('step')).toBeUndefined();
    expect(wrapper.emitted('close')).toHaveLength(1);
  });

  it('d leaves the card open: it stays in the list', () => {
    const wrapper = mountDetails();
    expect(runAction('d')).toBe(true);
    expect(actions.runDoeNu).toHaveBeenCalledOnce();
    expect(wrapper.emitted('step')).toBeUndefined();
    expect(wrapper.emitted('close')).toBeUndefined();
  });

  it('stays where it is when the card has no button for the key', () => {
    actions.runBacklog.mockReturnValueOnce(false);
    const wrapper = mountDetails();
    expect(runAction('l')).toBe(false);
    expect(wrapper.emitted('step')).toBeUndefined();
  });

  it('b goes on once a time is picked, and not before', () => {
    const wrapper = mountDetails();
    expect(runOpenBubblePopover()).toBe(true);
    expect(wrapper.emitted('step')).toBeUndefined();
    actions.runOpenBubble.mock.calls[0][0]();
    expect(wrapper.emitted('step')).toEqual([['card-3']]);
  });

  it('j and k go to the cards around it', () => {
    const wrapper = mountDetails();
    expect(runStep(1)).toBe(true);
    expect(runStep(-1)).toBe(true);
    expect(wrapper.emitted('step')).toEqual([['card-3'], ['card-1']]);
  });

  it('j and k do nothing at either end of the list', async () => {
    const wrapper = mountDetails();
    await wrapper.setProps({ previous: undefined, next: undefined });
    expect(runStep(1)).toBe(false);
    expect(runStep(-1)).toBe(false);
    expect(wrapper.emitted('step')).toBeUndefined();
  });

  it('r puts the cursor in the reply field', () => {
    mountDetails();
    expect(composerFocus).not.toHaveBeenCalled();
    expect(runOpenForReply()).toBe(true);
    expect(composerFocus).toHaveBeenCalledOnce();
  });

  it('acts on nothing for the card of the tour', () => {
    const wrapper = mountDetails({ card: { id: ONBOARDING_CARD_ID } });
    const ran = [
      runAction('v'), runAction('l'), runAction('d'), runSwitchTrack(), runOpenBubblePopover(),
    ];
    expect(ran).toEqual([false, false, false, false, false]);
    for (const action of Object.values(actions)) expect(action).not.toHaveBeenCalled();
    expect(wrapper.emitted('step')).toBeUndefined();
  });

  // This page stays up until the next one is there, and 'd' would take back what 'v' did.
  it('takes the keys and acts on none on the way to another page', async () => {
    const wrapper = mountDetails();
    const buttons = () => wrapper.findComponent({ name: 'CardActions' }).element.parentElement!;
    expect(buttons().hasAttribute('inert')).toBe(false);
    isNavigating.value = true;
    await nextTick();
    expect(buttons().hasAttribute('inert')).toBe(true);
    const ran = [
      runAction('v'), runAction('l'), runAction('d'), runSwitchTrack(), runOpenBubblePopover(),
      runOpenForReply(), runStep(1), runStep(-1),
    ];
    expect(ran).toEqual(Array(8).fill(true));
    for (const action of Object.values(actions)) expect(action).not.toHaveBeenCalled();
    expect(composerFocus).not.toHaveBeenCalled();
    expect(wrapper.emitted('step')).toBeUndefined();
    expect(wrapper.emitted('close')).toBeUndefined();
  });

  it('leaves the keys alone once the page is gone', () => {
    mountDetails().unmount();
    expect(runAction('v')).toBe(false);
    expect(runStep(1)).toBe(false);
  });
});

describe('CardDetails opened to reply', () => {
  it('starts in the reply field when that was asked for this card', async () => {
    requestReplyFocus('card-2');
    mountDetails();
    await vi.waitFor(() => expect(composerFocus).toHaveBeenCalledOnce());
  });

  it('does not when it was asked for another one', async () => {
    requestReplyFocus('card-9');
    mountDetails();
    await new Promise((resolve) => setTimeout(resolve));
    expect(composerFocus).not.toHaveBeenCalled();
  });
});

describe('CardDetails opened at the notes', () => {
  const heading = () => [...document.querySelectorAll('h2')].find((h) => h.textContent?.trim() === 'Mijn notities');
  beforeEach(() => {
    localStorage.clear();
    window.history.replaceState(null, '');
  });

  it('gives their heading focus', () => {
    mountDetails({ card: { notes: 'Bel terug' }, openAtNotes: true });
    expect(document.activeElement).toBe(heading());
  });

  it('shows notes the reader had hidden, and keeps that choice for the next time', () => {
    localStorage.setItem('waggle:card:card-2:notes-visible', '0');
    mountDetails({ card: { notes: 'Bel terug' }, openAtNotes: true });
    expect(heading()).toBeDefined();
    expect(localStorage.getItem('waggle:card:card-2:notes-visible')).toBe('0');
  });

  it('leaves focus where it was otherwise', () => {
    mountDetails({ card: { notes: 'Bel terug' } });
    expect(heading()).toBeDefined();
    expect(document.activeElement).toBe(document.body);
  });
});

describe('CardDetails reply heading', () => {
  const heading = (wrapper: ReturnType<typeof mountDetails>) => wrapper.get('h2').text();

  it('follows the destination of the composer', async () => {
    const wrapper = mountDetails({ content: makeContent({ channel_display_name: 'Koffiehoek' }) });
    expect(heading(wrapper)).toBe('Antwoord in thread');

    composerDestination.value = 'channel';
    await wrapper.vm.$nextTick();
    expect(heading(wrapper)).toBe('Nieuw bericht in kanaal Koffiehoek');
  });

  it('names the channel from the card when Mattermost has no message', async () => {
    const wrapper = mountDetails({
      card: { source_data: makeSourceData({ channel_name: 'koffie' }) },
      content: null,
    });
    composerDestination.value = 'channel';
    await wrapper.vm.$nextTick();
    expect(heading(wrapper)).toBe('Nieuw bericht in kanaal koffie');
  });
});

describe('CardDetails message and panels', () => {
  async function toggle(wrapper: ReturnType<typeof mountDetails>, text: string) {
    await wrapper.findAll('nldd-button').find((b) => b.attributes('text') === text)!.trigger('click');
  }
  const modes = (wrapper: ReturnType<typeof mountDetails>) =>
    wrapper.findAllComponents({ name: 'ChannelContextView' }).map((view) => view.props('mode'));

  // Hiding it for a panel that is still loading leaves the reader a spinner.
  it('keeps its own copy until the panel draws the message', async () => {
    panel.showsSavedMessage = false;
    const wrapper = mountDetails();
    await toggle(wrapper, 'Toon eerdere en latere berichten');
    expect(modes(wrapper)).toHaveLength(1);
    expect(wrapper.text()).toContain('hello');
  });

  it('drops it once the panel does', async () => {
    const wrapper = mountDetails();
    expect(wrapper.text()).toContain('hello');
    await toggle(wrapper, 'Toon eerdere en latere berichten');
    expect(wrapper.text()).not.toContain('hello');
  });

  it('shows the thread or the channel, never both', async () => {
    const wrapper = mountDetails({ content: makeContent({ reply_count: 2 }) });
    await toggle(wrapper, 'Toon de thread');
    expect(modes(wrapper)).toEqual(['thread']);
    await toggle(wrapper, 'Toon eerdere en latere berichten');
    expect(modes(wrapper)).toEqual([undefined]);
  });

  it('says so when Mattermost no longer has the message', () => {
    expect(mountDetails({ content: null }).text()).toContain('Bericht is niet meer beschikbaar in Mattermost');
  });
});
