import { ref, computed, defineComponent, h } from 'vue';
import type { Router } from 'vue-router';
import { mount } from '@vue/test-utils';
import { afterEach, describe, it, expect, vi, beforeEach } from 'vitest';

import type { AccountStatusResponse, Card, CardContent, MattermostSourceData } from '../../types/api';
import type { CardContentLookup } from '../../api/cardContent';
import {
  _resetCardActionBridgeForTests, runAction, runOpenBubblePopover, runOpenForReply, runSwitchTrack,
} from '../../lib/cardActionBridge';
import { createShortcutDispatcher } from '../../lib/shortcuts';
import { _resetStatusNotificationForTests, undoLatest } from '../../lib/statusNotification';
import { _resetNotificationsForTests, useNotificationList } from '../notifications';
import { useCardKeyboardNav } from '../../composables/useCardKeyboardNav';
import { copyMmLink } from '../../stores/copyLink';
import { _resetReplyFocusForTests, consumeReplyFocus } from '../../stores/replyFocus';
import { _resetUnfoldedForTests } from '../../stores/unfoldedMessages';

vi.mock('../../api/hooks', () => ({
  useCancelCleanup: vi.fn(),
  usePatchCard: vi.fn(),
  useMarkViewed: vi.fn(),
  useRetryCleanup: vi.fn(),
  useSettings: vi.fn(),
  useAccounts: vi.fn(),
}));

// Stub mention resolution so the row mounts without a QueryClient (this
// suite only exercises the avatar props).
vi.mock('../../api/mentions', () => ({
  useResolvedMentions: () => ({ data: { value: {} } }),
}));

// Shared spy so tests can assert CardRow's 'b' handler calls the exposed
// open() - real focus-transfer behavior is covered separately, against the
// real component, in BubbleMenuButton.test.ts.
const { bubbleMenuOpen } = vi.hoisted(() => ({ bubbleMenuOpen: vi.fn() }));
vi.mock('./BubbleMenuButton.vue', () => ({
  default: { name: 'BubbleMenuButton', template: '<div />', methods: { open: bubbleMenuOpen } },
}));
vi.mock('../../stores/copyLink', () => ({ copyMmLink: vi.fn() }));
vi.mock('./MmSourceBreadcrumb.vue', () => ({
  default: {
    name: 'MmSourceBreadcrumb',
    props: ['sd', 'content', 'contentSettled', 'scheme', 'server', 'serverUrl'],
    template: '<div />',
  },
}));
vi.mock('./CardShell.vue', () => ({
  default: { name: 'CardShell', template: '<div><slot /></div>' },
}));
vi.mock('../attachments/AttachmentPreview.vue', () => ({
  default: { name: 'AttachmentPreview', template: '<div />' },
}));
vi.mock('./ImageLightbox.vue', () => ({
  default: { name: 'ImageLightbox', template: '<div />' },
}));
vi.mock('../../composables/useImageLightbox', () => ({
  useImageLightbox: () => ({
    isOpen: ref(false),
    currentImage: ref(null),
    position: ref(null),
    openImages: vi.fn(),
    next: vi.fn(),
    prev: vi.fn(),
    close: vi.fn(),
  }),
}));

import * as hooks from '../../api/hooks';
import CardRow from './CardRow.vue';
import {
  todoCardRowConfig, notesCardRowConfig, readingListCardRowConfig, type CardRowConfig,
} from './cardListConfig';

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
    author_id: '',
    author_username: 'sam',
    author_display_name: 'Sam Example',
    author_avatar_version: 0,
    channel_display_name: 'general',
    channel_type: 'O',
    team_name: 'team',
    posted_at: '2026-04-27T00:00:00Z',
    reply_count: 0,
    attachments: [],
    ...overrides,
  };
}

/**
 * Stands in for one useCardsContent() result. The default is the settled
 * state - content for every card - so a test only says what is different.
 */
function makeLookup(
  opts: {
    content?: CardContent | null;
    isLoading?: boolean;
    isError?: boolean;
    isPaused?: boolean;
  } = {},
): CardContentLookup {
  const content = 'content' in opts ? opts.content : makeContent();
  return {
    content: () => content ?? undefined,
    isMissing: () => content === null,
    isLoading: opts.isLoading ?? false,
    isError: opts.isError ?? false,
    isPaused: opts.isPaused ?? false,
    refetch: () => {},
  };
}

function makeCard(sd: MattermostSourceData, accountId: string | null = 'acc-1'): Card {
  return {
    id: 'card-1',
    account_id: accountId,
    source: 'mattermost',
    source_id: 'p1',
    track: 'reading_list',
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
    source_data: sd,
    notes: '',
    created_at: '2026-04-27T00:00:00Z',
    updated_at: '2026-04-27T00:00:00Z',
  };
}

function mkAccount(overrides: Partial<AccountStatusResponse> = {}): AccountStatusResponse {
  return {
    id: 'acc-1',
    provider: 'mattermost',
    connected: true,
    base_url: 'https://mm.example.com/api/v4',
    label: 'Werk',
    status: 'ok',
    status_detail: null,
    username: 'sam',
    last_verified_at: null,
    ...overrides,
  };
}

function mountRow(
  sd: MattermostSourceData,
  accountId: string | null = 'acc-1',
  content: CardContent | null = makeContent(),
) {
  return mount(CardRow, {
    props: {
      card: makeCard(sd, accountId),
      config: readingListCardRowConfig,
      content: makeLookup({ content }),
      onOpen: () => {},
    },
  });
}

describe('CardRow reading-list avatar', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(hooks.usePatchCard).mockReturnValue({
      mutate: vi.fn(),
      isPending: ref(false),
    } as unknown as ReturnType<typeof hooks.usePatchCard>);
    vi.mocked(hooks.useCancelCleanup).mockReturnValue({
      mutateAsync: vi.fn(),
    } as unknown as ReturnType<typeof hooks.useCancelCleanup>);
    vi.mocked(hooks.useMarkViewed).mockReturnValue({
      mutate: vi.fn(),
      isPending: ref(false),
    } as unknown as ReturnType<typeof hooks.useMarkViewed>);
    vi.mocked(hooks.useRetryCleanup).mockReturnValue({
      mutate: vi.fn(),
      isPending: ref(false),
    } as unknown as ReturnType<typeof hooks.useRetryCleanup>);
    vi.mocked(hooks.useSettings).mockReturnValue({
      data: computed(() => ({ open_links_in_desktop_app: false })),
    } as unknown as ReturnType<typeof hooks.useSettings>);
    vi.mocked(hooks.useAccounts).mockReturnValue({
      data: computed(() => ({ accounts: [mkAccount()] })),
      isLoading: ref(false),
    } as unknown as ReturnType<typeof hooks.useAccounts>);
  });

  // The image -> initials -> icon fallback now lives inside nldd-avatar, which
  // is tested in the design system. What stays Waggle's responsibility is which
  // props it hands over: a src only when both ids are available, and initials
  // that survive a dead or absent image.
  //
  // These read attributes, which only works because nldd-avatar is a bare
  // HTMLElement stub here: Vue writes a property when the custom element
  // defines one and falls back to an attribute when it does not. In a real
  // browser the same bindings land on el.initials / el.name.

  it('passes the account-scoped avatar URL when both ids are present', () => {
    const wrapper = mountRow(makeSourceData(), 'acc-1', makeContent({ author_id: 'u1' }));
    const avatar = wrapper.find('nldd-avatar');
    expect(avatar.exists()).toBe(true);
    expect(avatar.attributes('src')).toContain('/api/mm/avatar/u1');
    expect(avatar.attributes('src')).toContain('account_id=acc-1');
  });

  it('omits src when author_id is absent (seed data), leaving the initials', () => {
    const wrapper = mountRow(makeSourceData(), 'acc-1', makeContent({ author_id: '' }));
    const avatar = wrapper.find('nldd-avatar');
    expect(avatar.attributes('src')).toBeUndefined();
    expect(avatar.attributes('initials')).toBe('SE');
  });

  it('omits src when the card has no account_id', () => {
    const wrapper = mountRow(makeSourceData(), null, makeContent({ author_id: 'u1' }));
    const avatar = wrapper.find('nldd-avatar');
    expect(avatar.attributes('src')).toBeUndefined();
    expect(avatar.attributes('initials')).toBe('SE');
  });

  it('is decorative: the author name sits next to it as text', () => {
    const wrapper = mountRow(makeSourceData(), 'acc-1', makeContent({ author_id: 'u1' }));
    const avatar = wrapper.find('nldd-avatar');
    expect(avatar.attributes('decorative')).toBeDefined();
    expect(wrapper.text()).toContain(avatar.attributes('name'));
  });
});

describe('CardRow failed unsave', () => {
  const retry = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(hooks.usePatchCard).mockReturnValue({
      mutate: vi.fn(),
      isPending: ref(false),
    } as unknown as ReturnType<typeof hooks.usePatchCard>);
    vi.mocked(hooks.useCancelCleanup).mockReturnValue({
      mutateAsync: vi.fn(),
    } as unknown as ReturnType<typeof hooks.useCancelCleanup>);
    vi.mocked(hooks.useMarkViewed).mockReturnValue({
      mutate: vi.fn(),
      isPending: ref(false),
    } as unknown as ReturnType<typeof hooks.useMarkViewed>);
    vi.mocked(hooks.useRetryCleanup).mockReturnValue({
      mutate: retry,
      isPending: ref(false),
    } as unknown as ReturnType<typeof hooks.useRetryCleanup>);
    vi.mocked(hooks.useSettings).mockReturnValue({
      data: computed(() => ({ open_links_in_desktop_app: false })),
    } as unknown as ReturnType<typeof hooks.useSettings>);
    vi.mocked(hooks.useAccounts).mockReturnValue({
      data: computed(() => ({ accounts: [mkAccount()] })),
      isLoading: ref(false),
    } as unknown as ReturnType<typeof hooks.useAccounts>);
  });

  it('shows the reason in a banner and retries without opening the card', async () => {
    const onOpen = vi.fn();
    const wrapper = mount(CardRow, {
      props: {
        card: { ...makeCard(makeSourceData()), cleanup_status: 'failed', cleanup_last_error: '403 Forbidden' },
        config: todoCardRowConfig,
        content: makeLookup(),
        onOpen,
      },
    });

    const banner = wrapper.find('nldd-banner[variant="warning"]');
    expect(banner.attributes('text')).toBe('Unsave in Mattermost mislukt');
    expect(banner.attributes('supporting-text')).toBe('403 Forbidden');

    await banner.find('nldd-button[slot="actions"]').trigger('click');
    expect(retry).toHaveBeenCalledWith('card-1');
    expect(onOpen).not.toHaveBeenCalled();
  });

  it('opens on Enter on the card itself, and leaves Enter on a button inside it to that button', () => {
    const onOpen = vi.fn();
    const wrapper = mount(CardRow, {
      props: {
        card: { ...makeCard(makeSourceData()), cleanup_status: 'failed' },
        config: todoCardRowConfig,
        content: makeLookup(),
        onOpen,
      },
    });
    const pressEnter = (el: Element) => {
      const e = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
      el.dispatchEvent(e);
      return e;
    };

    // A prevented keydown never becomes the button's click.
    expect(pressEnter(wrapper.get('nldd-button[slot="actions"]').element).defaultPrevented).toBe(false);
    expect(onOpen).not.toHaveBeenCalled();

    pressEnter(wrapper.get('[data-card-id]').element);
    expect(onOpen).toHaveBeenCalledTimes(1);
  });
});

// The message is fetched, so a row has three states, not one: waiting for the
// content, showing it, and the post being gone from Mattermost.
describe('CardRow content states', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(hooks.usePatchCard).mockReturnValue({
      mutate: vi.fn(),
      isPending: ref(false),
    } as unknown as ReturnType<typeof hooks.usePatchCard>);
    vi.mocked(hooks.useCancelCleanup).mockReturnValue({
      mutateAsync: vi.fn(),
    } as unknown as ReturnType<typeof hooks.useCancelCleanup>);
    vi.mocked(hooks.useMarkViewed).mockReturnValue({
      mutate: vi.fn(),
      isPending: ref(false),
    } as unknown as ReturnType<typeof hooks.useMarkViewed>);
    vi.mocked(hooks.useRetryCleanup).mockReturnValue({
      mutate: vi.fn(),
      isPending: ref(false),
    } as unknown as ReturnType<typeof hooks.useRetryCleanup>);
    vi.mocked(hooks.useSettings).mockReturnValue({
      data: computed(() => ({ open_links_in_desktop_app: false })),
    } as unknown as ReturnType<typeof hooks.useSettings>);
    vi.mocked(hooks.useAccounts).mockReturnValue({
      data: computed(() => ({ accounts: [mkAccount()] })),
      isLoading: ref(false),
    } as unknown as ReturnType<typeof hooks.useAccounts>);
  });

  function mountWith(content: CardContent | null | undefined, config = todoCardRowConfig) {
    return mount(CardRow, {
      props: {
        card: makeCard(makeSourceData()),
        config,
        content: makeLookup({ content }),
        onOpen: () => {},
      },
    });
  }

  it('renders the message from the content query', () => {
    const wrapper = mountWith(makeContent({ message: 'uit Mattermost' }));
    expect(wrapper.text()).toContain('uit Mattermost');
    expect(wrapper.text()).not.toContain('Bericht laden');
  });

  it('shows skeleton placeholders, and no author, while the content is loading', () => {
    const wrapper = mountWith(undefined);
    expect(wrapper.findAll('[data-testid="skeleton"]').length).toBeGreaterThan(0);
    expect(wrapper.text()).not.toContain('Sam Example');
    expect(wrapper.find('nldd-avatar').exists()).toBe(false);
  });

  // Guards the old fallback to card.updated_at: a date the message never had.
  it('shows no timestamp while the content is loading', () => {
    const loading = mountWith(undefined);
    const loaded = mountWith(makeContent({}));
    expect(loaded.text()).toMatch(/\d|gisteren|vandaag|net/i);
    expect(loading.text()).toBe('');
  });

  it('marks a loading row aria-busy and a loaded one not', () => {
    // The row's root is the Hint wrapper, so aria-busy sits on the card itself.
    expect(mountWith(undefined).find('[data-card-id]').attributes('aria-busy')).toBe('true');
    expect(
      mountWith(makeContent({})).find('[data-card-id]').attributes('aria-busy'),
    ).toBeUndefined();
  });

  // Hidden rather than removed, so the buttons arriving is not a second reflow.
  it('holds the quick actions inert while the content is loading', () => {
    const wrapper = mountWith(undefined);
    const bar = wrapper.find('[inert]');
    expect(bar.exists()).toBe(true);
    expect(bar.findAll('nldd-icon-button').length).toBeGreaterThan(0);
  });

  it('releases the quick actions once the content is in', () => {
    const wrapper = mountWith(makeContent({}));
    expect(wrapper.find('[inert]').exists()).toBe(false);
    expect(wrapper.findAll('nldd-icon-button').length).toBeGreaterThan(0);
  });

  // Status pills describe the card, not the message, so they are correct while it
  // loads - but they are chrome around content that is not there yet.
  it('holds the bubble pills back until the content is in', async () => {
    const card = makeCard(makeSourceData());
    card.bubble_up_at = '2026-04-27T00:00:00Z';
    const mount_ = (content: CardContent | undefined) => mount(CardRow, {
      props: {
        card, config: todoCardRowConfig, content: makeLookup({ content }),
        onOpen: () => {}, subKind: 'bubble' as const,
      },
    });
    expect(mount_(undefined).findAll('nldd-tag')).toHaveLength(0);
    expect(mount_(makeContent({})).findAll('nldd-tag').length).toBeGreaterThan(0);
  });

  it('holds the reading-list bubble date back until the content is in', () => {
    const card = makeCard(makeSourceData());
    card.is_bubbled = true;
    card.bubble_up_at = '2026-04-27T00:00:00Z';
    const wrapper = mount(CardRow, {
      props: {
        card, config: readingListCardRowConfig, content: makeLookup({ content: undefined }),
        onOpen: () => {},
      },
    });
    expect(wrapper.text()).toBe('');
  });

  it('shows no skeleton on a tombstone - it is resolved, not loading', () => {
    const wrapper = mountWith(null);
    expect(wrapper.findAll('[data-testid="skeleton"]').length).toBe(0);
    expect(wrapper.find('[data-card-id]').attributes('aria-busy')).toBeUndefined();
  });

  // Skeleton bars on a request that already failed promise a message that is
  // not coming: the banner above the list knows, the row has to say it too.
  it('says the body failed rather than drawing a skeleton forever', () => {
    const wrapper = mount(CardRow, {
      props: {
        card: makeCard(makeSourceData()),
        config: todoCardRowConfig,
        content: makeLookup({ content: undefined, isError: true }),
        onOpen: () => {},
      },
    });
    expect(wrapper.text()).toContain('Bericht kan niet worden geladen');
    expect(wrapper.findAll('[data-testid="skeleton"]').length).toBe(0);
    // The breadcrumb hears it too, or it keeps its own skeleton bar forever.
    expect(
      wrapper.findComponent({ name: 'MmSourceBreadcrumb' }).props('contentSettled'),
    ).toBe(true);
    // A card the reader can still act on, unlike one that is still loading.
    expect(wrapper.find('[inert]').exists()).toBe(false);
  });

  it('names the connection when the fetch is paused offline', () => {
    const wrapper = mount(CardRow, {
      props: {
        card: makeCard(makeSourceData()),
        config: todoCardRowConfig,
        content: makeLookup({ content: undefined, isPaused: true }),
        onOpen: () => {},
      },
    });
    expect(wrapper.text()).toContain('Geen verbinding');
    expect(wrapper.findAll('[data-testid="skeleton"]').length).toBe(0);
  });

  it('tombstones a card whose post is gone from Mattermost', () => {
    const wrapper = mountWith(null);
    expect(wrapper.text()).toContain('Bericht is niet meer beschikbaar in Mattermost');
    expect(wrapper.text()).not.toContain('Bericht laden');
    // No author, no avatar: there is nobody to attribute it to any more.
    expect(wrapper.find('nldd-avatar').exists()).toBe(false);
  });

  it('keeps the quick actions on a tombstone - the card is still yours to finish', () => {
    const wrapper = mountWith(null);
    const buttons = wrapper.findAll('nldd-icon-button');
    expect(buttons.length).toBeGreaterThan(0);
    expect(
      buttons.some((b) => b.attributes('accessible-label') === 'Voltooi'),
    ).toBe(true);
  });

  it('acts on a keyboard shortcut on a tombstone row too', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const patchMutate = vi.fn();
    vi.mocked(hooks.usePatchCard).mockReturnValue({
      mutate: patchMutate,
      isPending: ref(false),
    } as unknown as ReturnType<typeof hooks.usePatchCard>);

    const wrapper = mount(CardRow, {
      props: {
        card: makeCard(makeSourceData()),
        config: todoCardRowConfig,
        content: makeLookup({ content: null }),
        onOpen: () => {},
      },
      attachTo: container,
    });
    (wrapper.find('[data-card-id="card-1"]').element as HTMLElement).focus();

    expect(runAction('v')).toBe(true);
    expect(patchMutate).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'card-1', completed_at: expect.any(String) }),
    );

    wrapper.unmount();
    _resetCardActionBridgeForTests();
    _resetStatusNotificationForTests();
    _resetNotificationsForTests();
    document.body.innerHTML = '';
  });

  it('falls back to "onbekend" in the aria-label while the author is unknown', () => {
    const loading = mountWith(undefined);
    expect(loading.find('[data-card-id="card-1"]').attributes('aria-label'))
      .toBe('Mattermost bericht van onbekend');

    const settled = mountWith(makeContent({ author_display_name: 'Noor' }));
    expect(settled.find('[data-card-id="card-1"]').attributes('aria-label'))
      .toBe('Mattermost bericht van Noor');
  });

  it('tombstones the reading-list variant as well, without a "Meer lezen" toggle', () => {
    const wrapper = mountWith(null, readingListCardRowConfig);
    expect(wrapper.text()).toContain('Bericht is niet meer beschikbaar in Mattermost');
    expect(wrapper.find('nldd-button[text="Meer lezen"]').exists()).toBe(false);
  });
});

describe('CardRow hint anchors', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(hooks.usePatchCard).mockReturnValue({
      mutate: vi.fn(),
      isPending: ref(false),
    } as unknown as ReturnType<typeof hooks.usePatchCard>);
    vi.mocked(hooks.useCancelCleanup).mockReturnValue({
      mutateAsync: vi.fn(),
    } as unknown as ReturnType<typeof hooks.useCancelCleanup>);
    vi.mocked(hooks.useMarkViewed).mockReturnValue({
      mutate: vi.fn(),
      isPending: ref(false),
    } as unknown as ReturnType<typeof hooks.useMarkViewed>);
    vi.mocked(hooks.useRetryCleanup).mockReturnValue({
      mutate: vi.fn(),
      isPending: ref(false),
    } as unknown as ReturnType<typeof hooks.useRetryCleanup>);
    vi.mocked(hooks.useSettings).mockReturnValue({
      data: computed(() => ({ open_links_in_desktop_app: false })),
    } as unknown as ReturnType<typeof hooks.useSettings>);
    vi.mocked(hooks.useAccounts).mockReturnValue({
      data: computed(() => ({ accounts: [mkAccount()] })),
      isLoading: ref(false),
    } as unknown as ReturnType<typeof hooks.useAccounts>);
  });

  it('shows an active Hint when actionsHintActive is true (reading-list)', () => {
    const wrapper = mount(CardRow, {
      props: {
        card: makeCard(makeSourceData()),
        content: makeLookup(),
        config: readingListCardRowConfig,
        onOpen: () => {},
        actionsHintActive: true,
      },
    });
    const hints = wrapper.findAllComponents({ name: 'Hint' });
    expect(hints.some((h) => h.props('active') === true)).toBe(true);
  });

  it('shows an active Hint when actionsHintActive is true (inbox)', () => {
    const wrapper = mount(CardRow, {
      props: {
        card: makeCard(makeSourceData()),
        content: makeLookup(),
        config: todoCardRowConfig,
        onOpen: () => {},
        actionsHintActive: true,
      },
    });
    const hints = wrapper.findAllComponents({ name: 'Hint' });
    expect(hints.some((h) => h.props('active') === true)).toBe(true);
  });

  it('shows an active Hint when rowHintActive is true', () => {
    const wrapper = mount(CardRow, {
      props: {
        card: makeCard(makeSourceData()),
        content: makeLookup(),
        config: readingListCardRowConfig,
        onOpen: () => {},
        rowHintActive: true,
      },
    });
    const hints = wrapper.findAllComponents({ name: 'Hint' });
    expect(hints.some((h) => h.props('active') === true)).toBe(true);
  });

  it('no active Hint when neither actionsHintActive nor rowHintActive', () => {
    const wrapper = mount(CardRow, {
      props: {
        card: makeCard(makeSourceData()),
        content: makeLookup(),
        config: readingListCardRowConfig,
        onOpen: () => {},
      },
    });
    const hints = wrapper.findAllComponents({ name: 'Hint' });
    expect(hints.every((h) => h.props('active') === false)).toBe(true);
  });
});

describe('CardRow server badge', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(hooks.usePatchCard).mockReturnValue({
      mutate: vi.fn(),
      isPending: ref(false),
    } as unknown as ReturnType<typeof hooks.usePatchCard>);
    vi.mocked(hooks.useCancelCleanup).mockReturnValue({
      mutateAsync: vi.fn(),
    } as unknown as ReturnType<typeof hooks.useCancelCleanup>);
    vi.mocked(hooks.useMarkViewed).mockReturnValue({
      mutate: vi.fn(),
      isPending: ref(false),
    } as unknown as ReturnType<typeof hooks.useMarkViewed>);
    vi.mocked(hooks.useRetryCleanup).mockReturnValue({
      mutate: vi.fn(),
      isPending: ref(false),
    } as unknown as ReturnType<typeof hooks.useRetryCleanup>);
    vi.mocked(hooks.useSettings).mockReturnValue({
      data: computed(() => ({ open_links_in_desktop_app: false })),
    } as unknown as ReturnType<typeof hooks.useSettings>);
  });

  it('passes no server crumb with a single connected server', () => {
    vi.mocked(hooks.useAccounts).mockReturnValue({
      data: computed(() => ({ accounts: [mkAccount({ id: 'acc-1', label: 'Werk' })] })),
      isLoading: ref(false),
    } as unknown as ReturnType<typeof hooks.useAccounts>);

    const wrapper = mountRow(makeSourceData(), 'acc-1', makeContent({ author_id: 'u1' }));
    const crumb = wrapper.findComponent({ name: 'MmSourceBreadcrumb' });
    expect(crumb.exists()).toBe(true);
    // Stub declares no props, so the binding falls through as an attribute;
    // a null server renders no attribute at all.
    expect(crumb.attributes('server')).toBeUndefined();
  });

  it('passes the server name as the leading crumb at 2+ connected servers', () => {
    vi.mocked(hooks.useAccounts).mockReturnValue({
      data: computed(() => ({
        accounts: [
          mkAccount({ id: 'acc-1', label: 'Werk' }),
          mkAccount({ id: 'acc-2', label: 'Privé' }),
        ],
      })),
      isLoading: ref(false),
    } as unknown as ReturnType<typeof hooks.useAccounts>);

    const wrapper = mountRow(makeSourceData(), 'acc-2', makeContent({ author_id: 'u1' }));
    const crumb = wrapper.findComponent({ name: 'MmSourceBreadcrumb' });
    // props(), not attributes(): the stub declares its props, so Vue binds
    // rather than falling back to setAttribute.
    expect(crumb.props('server')).toBe('Privé');
  });
});

describe('CardRow note block (config.showNotes)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(hooks.usePatchCard).mockReturnValue({
      mutate: vi.fn(),
      isPending: ref(false),
    } as unknown as ReturnType<typeof hooks.usePatchCard>);
    vi.mocked(hooks.useCancelCleanup).mockReturnValue({
      mutateAsync: vi.fn(),
    } as unknown as ReturnType<typeof hooks.useCancelCleanup>);
    vi.mocked(hooks.useMarkViewed).mockReturnValue({
      mutate: vi.fn(),
      isPending: ref(false),
    } as unknown as ReturnType<typeof hooks.useMarkViewed>);
    vi.mocked(hooks.useRetryCleanup).mockReturnValue({
      mutate: vi.fn(),
      isPending: ref(false),
    } as unknown as ReturnType<typeof hooks.useRetryCleanup>);
    vi.mocked(hooks.useSettings).mockReturnValue({
      data: computed(() => ({ open_links_in_desktop_app: false })),
    } as unknown as ReturnType<typeof hooks.useSettings>);
    vi.mocked(hooks.useAccounts).mockReturnValue({
      data: computed(() => ({ accounts: [mkAccount()] })),
      isLoading: ref(false),
    } as unknown as ReturnType<typeof hooks.useAccounts>);
  });

  it('renders the note text when config.showNotes is true and the card has a note (Notities overview)', () => {
    const card = { ...makeCard(makeSourceData()), notes: 'Even nakijken morgen' };
    const wrapper = mount(CardRow, {
      props: { card, config: notesCardRowConfig, content: makeLookup(), onOpen: () => {} },
    });
    expect(wrapper.text()).toContain('Even nakijken morgen');
    // The note is a headed block: the "Notitie" heading marks it off from
    // the message body.
    expect(wrapper.text()).toContain('Notitie');
  });

  it('renders no note text when the card has no note, even with config.showNotes true', () => {
    const card = { ...makeCard(makeSourceData()), notes: '' };
    const wrapper = mount(CardRow, {
      props: { card, config: notesCardRowConfig, content: makeLookup(), onOpen: () => {} },
    });
    expect(wrapper.text()).not.toContain('Even nakijken morgen');
  });

  it('does not render the note when config.showNotes is false, even with a note present (reading list)', () => {
    const card = { ...makeCard(makeSourceData()), notes: 'Even nakijken morgen' };
    const wrapper = mount(CardRow, {
      props: { card, config: readingListCardRowConfig, content: makeLookup(), onOpen: () => {} },
    });
    expect(wrapper.text()).not.toContain('Even nakijken morgen');
  });

  it('does not render the note when config.showNotes is false, even with a note present (inbox)', () => {
    const card = { ...makeCard(makeSourceData()), notes: 'Even nakijken morgen' };
    const wrapper = mount(CardRow, {
      props: { card, config: todoCardRowConfig, content: makeLookup(), onOpen: () => {} },
    });
    expect(wrapper.text()).not.toContain('Even nakijken morgen');
  });
});

describe('CardRow state tag', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(hooks.usePatchCard).mockReturnValue({
      mutate: vi.fn(),
      isPending: ref(false),
    } as unknown as ReturnType<typeof hooks.usePatchCard>);
    vi.mocked(hooks.useCancelCleanup).mockReturnValue({
      mutateAsync: vi.fn(),
    } as unknown as ReturnType<typeof hooks.useCancelCleanup>);
    vi.mocked(hooks.useMarkViewed).mockReturnValue({
      mutate: vi.fn(),
      isPending: ref(false),
    } as unknown as ReturnType<typeof hooks.useMarkViewed>);
    vi.mocked(hooks.useRetryCleanup).mockReturnValue({
      mutate: vi.fn(),
      isPending: ref(false),
    } as unknown as ReturnType<typeof hooks.useRetryCleanup>);
    vi.mocked(hooks.useSettings).mockReturnValue({
      data: computed(() => ({ open_links_in_desktop_app: false })),
    } as unknown as ReturnType<typeof hooks.useSettings>);
    vi.mocked(hooks.useAccounts).mockReturnValue({
      data: computed(() => ({ accounts: [mkAccount()] })),
      isLoading: ref(false),
    } as unknown as ReturnType<typeof hooks.useAccounts>);
  });

  function tags(
    track: Card['track'],
    completed: boolean,
    config: CardRowConfig,
    hideStateTag?: boolean,
  ): (string | undefined)[] {
    const card: Card = {
      ...makeCard(makeSourceData()),
      track,
      completed_at: completed ? '2026-04-28T00:00:00Z' : null,
    };
    const wrapper = mount(CardRow, {
      props: { card, config, content: makeLookup(), onOpen: () => {}, hideStateTag },
    });
    return wrapper.findAll('nldd-tag').map((t) => t.attributes('text'));
  }

  it('tags a completed todo card "Voltooid"', () => {
    expect(tags('todo', true, todoCardRowConfig)).toEqual(['Voltooid']);
  });

  it('tags a read reading-list card "Gelezen"', () => {
    expect(tags('reading_list', true, readingListCardRowConfig)).toEqual(['Gelezen']);
  });

  it('names the state by track on Notities, where both tracks share one variant', () => {
    expect(tags('todo', true, notesCardRowConfig)).toEqual(['Voltooid']);
    expect(tags('reading_list', true, notesCardRowConfig)).toEqual(['Gelezen']);
  });

  it('tags no open card', () => {
    expect(tags('todo', false, todoCardRowConfig)).toEqual([]);
    expect(tags('reading_list', false, readingListCardRowConfig)).toEqual([]);
    expect(tags('todo', false, notesCardRowConfig)).toEqual([]);
  });

  it('leaves the tag out when the section heading already says it', () => {
    expect(tags('todo', true, todoCardRowConfig, true)).toEqual([]);
    expect(tags('reading_list', true, readingListCardRowConfig, true)).toEqual([]);
  });
});

describe('CardRow keyboard action bridge (cardActionBridge)', () => {
  let patchMutate: ReturnType<typeof vi.fn>;
  let markViewedMutate: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    patchMutate = vi.fn();
    markViewedMutate = vi.fn();
    vi.mocked(hooks.usePatchCard).mockReturnValue({
      mutate: patchMutate,
      isPending: ref(false),
    } as unknown as ReturnType<typeof hooks.usePatchCard>);
    vi.mocked(hooks.useCancelCleanup).mockReturnValue({
      mutateAsync: vi.fn().mockResolvedValue(undefined),
    } as unknown as ReturnType<typeof hooks.useCancelCleanup>);
    vi.mocked(hooks.useMarkViewed).mockReturnValue({
      mutate: markViewedMutate,
      isPending: ref(false),
    } as unknown as ReturnType<typeof hooks.useMarkViewed>);
    vi.mocked(hooks.useRetryCleanup).mockReturnValue({
      mutate: vi.fn(),
      isPending: ref(false),
    } as unknown as ReturnType<typeof hooks.useRetryCleanup>);
    vi.mocked(hooks.useSettings).mockReturnValue({
      data: computed(() => ({ open_links_in_desktop_app: false })),
    } as unknown as ReturnType<typeof hooks.useSettings>);
    vi.mocked(hooks.useAccounts).mockReturnValue({
      data: computed(() => ({ accounts: [mkAccount()] })),
      isLoading: ref(false),
    } as unknown as ReturnType<typeof hooks.useAccounts>);
  });

  afterEach(() => {
    _resetCardActionBridgeForTests();
    _resetStatusNotificationForTests();
    _resetNotificationsForTests();
    _resetReplyFocusForTests();
    document.body.innerHTML = '';
  });

  function cardWithId(id: string, overrides: Partial<Card> = {}): Card {
    return { ...makeCard(makeSourceData()), id, ...overrides };
  }

  function mountFocused(card: Card, config: CardRowConfig, onOpen: () => void = () => {}) {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const wrapper = mount(CardRow, {
      props: { card, config, content: makeLookup(), onOpen },
      attachTo: container,
    });
    const el = wrapper.find(`[data-card-id="${card.id}"]`).element as HTMLElement;
    el.focus();
    return { wrapper, el };
  }

  // Timestamps differ per run; compare which fields each action sets.
  function normalize(calls: unknown[][]): Record<string, unknown>[] {
    return calls.map(([arg]) => (typeof arg === 'object' && arg !== null
      ? Object.fromEntries(Object.entries(arg).map(([k, v]) => [k, typeof v === 'string' && /^\d{4}-/.test(v) ? 'ts' : v]))
      : { arg }));
  }

  it.each([
    ['a new todo card', todoCardRowConfig, { track: 'todo' as const, completed_at: null, started_at: null, viewed_at: null }],
    ['a todo card in Doe nu', todoCardRowConfig, { track: 'todo' as const, started_at: '2026-04-27T00:00:00Z', viewed_at: '2026-04-27T00:00:00Z' }],
    ['an unread reading-list card', readingListCardRowConfig, { track: 'reading_list' as const, completed_at: null }],
    ['a read reading-list card', readingListCardRowConfig, { track: 'reading_list' as const, completed_at: '2026-04-27T00:00:00Z' }],
  ])('on %s, each quick action\'s shortcut hint is a key that does what its button does', async (_name, config, overrides) => {
    const card = cardWithId('hint-card', overrides);
    const { wrapper, el } = mountFocused(card, config);
    const dispatch = createShortcutDispatcher({ router: { push: vi.fn() } as unknown as Router });
    const hinted = wrapper.findAll('nldd-icon-button[shortcut]:not([data-mm-open])');
    expect(hinted.length).toBeGreaterThan(0);
    for (const button of hinted) {
      const key = button.attributes('shortcut')!.toLowerCase();
      patchMutate.mockClear();
      markViewedMutate.mockClear();
      await button.trigger('click');
      const byClick = [...normalize(patchMutate.mock.calls), ...normalize(markViewedMutate.mock.calls)];
      expect(byClick.length, key).toBeGreaterThan(0);

      patchMutate.mockClear();
      markViewedMutate.mockClear();
      el.focus();
      dispatch(new KeyboardEvent('keydown', { key, cancelable: true }));
      const byKey = [...normalize(patchMutate.mock.calls), ...normalize(markViewedMutate.mock.calls)];
      expect(byKey.length, key).toBe(byClick.length);
      byClick.forEach((fields, n) => expect(byKey[n], key).toMatchObject(fields));
    }
  });

  it('labels the Mattermost link with the key that opens it', () => {
    const { wrapper } = mountFocused(cardWithId('hint-mm'), todoCardRowConfig);
    expect(wrapper.get('nldd-icon-button[data-mm-open]').attributes('shortcut')).toBe('M');
  });

  it.each([
    ['todo', todoCardRowConfig],
    ['reading-list', readingListCardRowConfig],
  ])('copies the link on a %s card without opening the card', async (_name, config) => {
    const onOpen = vi.fn();
    const { wrapper } = mountFocused(cardWithId('copy-link'), config, onOpen);

    await wrapper.get('[data-testid="card-copy-link"]').trigger('click');
    expect(copyMmLink).toHaveBeenLastCalledWith(expect.stringMatching(/^https:.*\/pl\//));
    expect(onOpen).not.toHaveBeenCalled();
  });

  it('"v" runs the same mutation the Voltooi button runs, and shows the undo notification', async () => {
    const card = cardWithId('inbox-1', { completed_at: null, source: 'mattermost' });
    mountFocused(card, todoCardRowConfig);

    expect(runAction('v')).toBe(true);
    expect(patchMutate).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'inbox-1', completed_at: expect.any(String) }),
    );

    await vi.waitFor(() => {
      const notifications = useNotificationList().value;
      expect(notifications.some((t) => t.message === 'Voltooid' && t.actionLabel === 'Ongedaan maken')).toBe(true);
    });
  });

  it('does nothing, and does not consume the key, when the action is not shown on this card', () => {
    // completed_at already set: the inbox 'complete' quick action's show() is false here.
    const card = cardWithId('inbox-done', { completed_at: '2026-04-27T00:00:00Z' });
    mountFocused(card, todoCardRowConfig);

    expect(runAction('v')).toBe(false);
    expect(patchMutate).not.toHaveBeenCalled();
  });

  it('a row that is mounted but never focused does not act on "v"', () => {
    const card = cardWithId('never-focused', { completed_at: null });
    const container = document.createElement('div');
    document.body.appendChild(container);
    mount(CardRow, {
      props: { card, config: todoCardRowConfig, content: makeLookup(), onOpen: () => {} },
      attachTo: container,
    });
    // Deliberately not focused: mounting alone must not register a runner.

    expect(runAction('v')).toBe(false);
    expect(patchMutate).not.toHaveBeenCalled();
  });

  it('stops acting once focus leaves the card (focusout to nothing, like a blur to body)', () => {
    const card = cardWithId('blur-me', { completed_at: null });
    const { el } = mountFocused(card, todoCardRowConfig);

    expect(runAction('v')).toBe(true);
    expect(patchMutate).toHaveBeenCalledWith(expect.objectContaining({ id: 'blur-me' }));
    patchMutate.mockClear();

    // relatedTarget: null is what the browser sends when focus leaves to
    // nowhere in particular (e.g. document.body), the same shape onCardFocusOut
    // must treat as "left the card".
    el.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: null }));

    expect(runAction('v')).toBe(false);
    expect(patchMutate).not.toHaveBeenCalled();
  });

  it('only the focused card acts, not the other rendered card', () => {
    const cardA = cardWithId('row-a', { completed_at: null });
    const cardB = cardWithId('row-b', { completed_at: null });

    mountFocused(cardA, todoCardRowConfig);
    const { el: elB } = mountFocused(cardB, todoCardRowConfig);
    // Focusing B registers it as the active runner; A is no longer focused.
    elB.focus();

    expect(runAction('v')).toBe(true);
    expect(patchMutate).toHaveBeenCalledWith(expect.objectContaining({ id: 'row-b' }));
    expect(patchMutate).not.toHaveBeenCalledWith(expect.objectContaining({ id: 'row-a' }));
  });

  it('after the focused row unmounts, "v" does nothing rather than acting on a stale row', () => {
    const card = cardWithId('doomed', { completed_at: null });
    const { wrapper } = mountFocused(card, todoCardRowConfig);

    wrapper.unmount();

    expect(runAction('v')).toBe(false);
    expect(patchMutate).not.toHaveBeenCalled();
  });

  it('"v" toggles read on a focused reading-list card via toggle-read', () => {
    const card = cardWithId('rl-1', { completed_at: null });
    mountFocused(card, readingListCardRowConfig);

    expect(runAction('v')).toBe(true);
    expect(patchMutate).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'rl-1', completed_at: expect.any(String) }),
    );
  });

  it('"v" does nothing, and does not consume the key, on an already-read reading-list card', () => {
    // 'v' names a destination (afgehandeld), not a toggle - the way back is 'd'.
    const card = cardWithId('rl-read', { completed_at: '2026-04-27T00:00:00Z' });
    mountFocused(card, readingListCardRowConfig);

    expect(runAction('v')).toBe(false);
    expect(patchMutate).not.toHaveBeenCalled();
  });

  it('"d" runs to-doe-nu on a new inbox card', () => {
    const card = cardWithId('inbox-new', { started_at: null, viewed_at: null, completed_at: null });
    mountFocused(card, todoCardRowConfig);

    expect(runAction('d')).toBe(true);
    expect(patchMutate).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'inbox-new', started_at: expect.any(String), completed_at: null }),
    );
  });

  it('"d" does nothing on an inbox card already in Doe nu', () => {
    const card = cardWithId('inbox-doe-nu', { started_at: '2026-04-27T00:00:00Z', completed_at: null });
    mountFocused(card, todoCardRowConfig);

    expect(runAction('d')).toBe(false);
    expect(patchMutate).not.toHaveBeenCalled();
  });

  it('"d" pops the bubble on a bubbled reading-list card', () => {
    const card = cardWithId('rl-bubbled', { is_bubbled: true, completed_at: null });
    mountFocused(card, readingListCardRowConfig);

    expect(runAction('d')).toBe(true);
    expect(patchMutate).toHaveBeenCalledWith({ id: 'rl-bubbled', bubble_up_at: null });
  });

  it('"d" makes a read reading-list card unread again', () => {
    const card = cardWithId('rl-read', { completed_at: '2026-04-27T00:00:00Z', is_bubbled: false });
    mountFocused(card, readingListCardRowConfig);

    expect(runAction('d')).toBe(true);
    expect(patchMutate).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'rl-read', completed_at: null }),
    );
  });

  it('"d" does nothing on a reading-list card already in Nog te lezen', () => {
    const card = cardWithId('rl-unread', { completed_at: null, is_bubbled: false });
    mountFocused(card, readingListCardRowConfig);

    expect(runAction('d')).toBe(false);
    expect(patchMutate).not.toHaveBeenCalled();
  });

  it('"l" runs to-backlog-new on a new inbox card', () => {
    const card = cardWithId('inbox-new', { started_at: null, viewed_at: null, completed_at: null });
    mountFocused(card, todoCardRowConfig);

    expect(runAction('l')).toBe(true);
    expect(markViewedMutate).toHaveBeenCalledWith('inbox-new');
    expect(patchMutate).not.toHaveBeenCalled();
  });

  it('"l" runs to-backlog-other on a Doe-nu inbox card', () => {
    const card = cardWithId('inbox-doe-nu', { started_at: '2026-04-27T00:00:00Z', viewed_at: '2026-04-27T00:00:00Z', completed_at: null });
    mountFocused(card, todoCardRowConfig);

    expect(runAction('l')).toBe(true);
    expect(patchMutate).toHaveBeenCalledWith({
      id: 'inbox-doe-nu', started_at: null, completed_at: null, bubble_up_at: null,
    });
  });

  it('"l" on a Doe-nu card that came straight from Nieuw does not send it back there', () => {
    const card = cardWithId('inbox-doe-nu', { track: 'todo', started_at: '2026-04-27T00:00:00Z', viewed_at: null, completed_at: null });
    mountFocused(card, todoCardRowConfig);

    expect(runAction('l')).toBe(true);
    expect(patchMutate).toHaveBeenCalledWith({
      id: 'inbox-doe-nu', started_at: null, completed_at: null, bubble_up_at: null, viewed_at: expect.any(String),
    });
  });

  // Only a choice takes a card out of Nieuw. Elsewhere, opening still
  // stamps viewed_at, which clears the "bubbled up" tag.
  it.each([
    ['in Nieuw', { started_at: null, viewed_at: null }, false],
    ['in Doe nu', { started_at: '2026-04-27T00:00:00Z', viewed_at: null }, true],
    ['in Backlog', { started_at: null, viewed_at: '2026-04-27T00:00:00Z' }, true],
    ['bubbled up', { started_at: null, viewed_at: null, bubble_up_at: '2026-04-27T00:00:00Z', is_bubbled: false }, true],
  ])('opening a card %s', (_name, overrides, marks) => {
    const { el } = mountFocused(cardWithId('opened', { completed_at: null, ...overrides }), todoCardRowConfig);
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(markViewedMutate).toHaveBeenCalledTimes(marks ? 1 : 0);
  });

  it('"l" does nothing on an inbox card already in Backlog', () => {
    const card = cardWithId('inbox-backlog', { started_at: null, viewed_at: '2026-04-27T00:00:00Z', completed_at: null });
    mountFocused(card, todoCardRowConfig);

    expect(runAction('l')).toBe(false);
    expect(patchMutate).not.toHaveBeenCalled();
    expect(markViewedMutate).not.toHaveBeenCalled();
  });

  it('"l" does nothing in the reading list, on any card, and does not consume the key', () => {
    const unread = cardWithId('rl-unread', { completed_at: null, is_bubbled: false });
    mountFocused(unread, readingListCardRowConfig);

    expect(runAction('l')).toBe(false);
    expect(patchMutate).not.toHaveBeenCalled();
  });

  it('"b" opens the card\'s bubble-up popover and does not mutate', () => {
    const card = cardWithId('inbox-1', { completed_at: null });
    mountFocused(card, todoCardRowConfig);

    expect(runOpenBubblePopover()).toBe(true);
    expect(bubbleMenuOpen).toHaveBeenCalledOnce();
    expect(patchMutate).not.toHaveBeenCalled();
  });

  it('"b" with no card focused is a no-op that consumes nothing', () => {
    expect(runOpenBubblePopover()).toBe(false);
    expect(bubbleMenuOpen).not.toHaveBeenCalled();
  });

  it('"w" moves an inbox card to the reading list, resetting started_at/completed_at', () => {
    const card = cardWithId('inbox-1', {
      track: 'todo', started_at: '2026-04-27T00:00:00Z', completed_at: null,
    });
    mountFocused(card, todoCardRowConfig);

    expect(runSwitchTrack()).toBe(true);
    expect(patchMutate).toHaveBeenCalledWith({
      id: 'inbox-1', track: 'reading_list', completed_at: null, started_at: null,
    });
  });

  it('"w" moves a reading-list card back to the inbox, resetting completed_at only', () => {
    const card = cardWithId('rl-1', {
      track: 'reading_list', started_at: null, completed_at: '2026-04-27T00:00:00Z',
    });
    mountFocused(card, readingListCardRowConfig);

    expect(runSwitchTrack()).toBe(true);
    expect(patchMutate).toHaveBeenCalledWith({ id: 'rl-1', track: 'todo', completed_at: null });
  });

  it('"w" works on an inbox card even when the "Naar leeslijst" quick action is not shown (not Nieuw)', () => {
    // to-reading-list.show() is isNew only; this card is Doe nu.
    const card = cardWithId('inbox-doe-nu', {
      track: 'todo', started_at: '2026-04-27T00:00:00Z', viewed_at: '2026-04-27T00:00:00Z', completed_at: null,
    });
    mountFocused(card, todoCardRowConfig);

    expect(runSwitchTrack()).toBe(true);
    expect(patchMutate).toHaveBeenCalledWith({
      id: 'inbox-doe-nu', track: 'reading_list', completed_at: null, started_at: null,
    });
  });

  it('"r" opens the card, requests reply focus for it, and does not mutate', () => {
    const card = cardWithId('inbox-1', { completed_at: null });
    const onOpen = vi.fn();
    mountFocused(card, todoCardRowConfig, onOpen);

    expect(runOpenForReply()).toBe(true);
    expect(onOpen).toHaveBeenCalledOnce();
    // consumeReplyFocus clears the request, so a true result here proves 'r'
    // set it for exactly this card id.
    expect(consumeReplyFocus('inbox-1')).toBe(true);
    expect(patchMutate).not.toHaveBeenCalled();
  });

  it('"r" works in the reading list too, independent of config.quickActions', () => {
    const card = cardWithId('rl-1', { track: 'reading_list' });
    const onOpen = vi.fn();
    mountFocused(card, readingListCardRowConfig, onOpen);

    expect(runOpenForReply()).toBe(true);
    expect(onOpen).toHaveBeenCalledOnce();
  });

  it('"r" with no card focused is a no-op that consumes nothing', () => {
    const onOpen = vi.fn();
    expect(runOpenForReply()).toBe(false);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it('"r" does nothing on a card whose source is not Mattermost - no reply field exists there', () => {
    // CardDetails only renders ReplyComposer for card.source === 'mattermost'.
    // CardSource is a single-value union today (see CardSourceIsStillSingular in
    // types/api.ts), so this branch is currently unreachable in the app, but the
    // guard stays for the day a second source returns.
    const card = cardWithId('inbox-1', { source: 'github' as Card['source'] });
    const onOpen = vi.fn();
    mountFocused(card, todoCardRowConfig, onOpen);

    expect(runOpenForReply()).toBe(false);
    expect(onOpen).not.toHaveBeenCalled();
  });
});

describe('CardRow keyboard action bridge - undo notification', () => {
  let patchMutate: ReturnType<typeof vi.fn>;
  let markViewedMutate: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    patchMutate = vi.fn();
    markViewedMutate = vi.fn();
    vi.mocked(hooks.usePatchCard).mockReturnValue({
      mutate: patchMutate,
      isPending: ref(false),
    } as unknown as ReturnType<typeof hooks.usePatchCard>);
    vi.mocked(hooks.useCancelCleanup).mockReturnValue({
      mutateAsync: vi.fn().mockResolvedValue(undefined),
    } as unknown as ReturnType<typeof hooks.useCancelCleanup>);
    vi.mocked(hooks.useMarkViewed).mockReturnValue({
      mutate: markViewedMutate,
      isPending: ref(false),
    } as unknown as ReturnType<typeof hooks.useMarkViewed>);
    vi.mocked(hooks.useRetryCleanup).mockReturnValue({
      mutate: vi.fn(),
      isPending: ref(false),
    } as unknown as ReturnType<typeof hooks.useRetryCleanup>);
    vi.mocked(hooks.useSettings).mockReturnValue({
      data: computed(() => ({ open_links_in_desktop_app: false })),
    } as unknown as ReturnType<typeof hooks.useSettings>);
    vi.mocked(hooks.useAccounts).mockReturnValue({
      data: computed(() => ({ accounts: [mkAccount()] })),
      isLoading: ref(false),
    } as unknown as ReturnType<typeof hooks.useAccounts>);
  });

  afterEach(() => {
    _resetCardActionBridgeForTests();
    _resetStatusNotificationForTests();
    _resetNotificationsForTests();
    document.body.innerHTML = '';
  });

  function cardWithId(id: string, overrides: Partial<Card> = {}): Card {
    return { ...makeCard(makeSourceData()), id, ...overrides };
  }

  function mountFocused(card: Card, config: CardRowConfig) {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const wrapper = mount(CardRow, {
      props: { card, config, content: makeLookup(), onOpen: () => {} },
      attachTo: container,
    });
    const el = wrapper.find(`[data-card-id="${card.id}"]`).element as HTMLElement;
    el.focus();
    return { wrapper, el };
  }

  it('"d" to-doe-nu shows a "Naar doe nu" notification whose undo restores the prior stage', () => {
    const card = cardWithId('inbox-new', {
      started_at: null, viewed_at: null, completed_at: null, bubble_up_at: null,
    });
    mountFocused(card, todoCardRowConfig);

    expect(runAction('d')).toBe(true);
    const notifications = useNotificationList().value;
    expect(notifications).toHaveLength(1);
    expect(notifications[0]).toMatchObject({ message: 'Naar doe nu', actionLabel: 'Ongedaan maken' });

    patchMutate.mockClear();
    expect(undoLatest()).toBe(true);
    expect(patchMutate).toHaveBeenCalledWith({
      id: 'inbox-new', started_at: null, completed_at: null, bubble_up_at: null,
    });
  });

  it('"d" pop-bubble shows a "Naar nog te lezen" notification whose undo restores the bubble', () => {
    const card = cardWithId('rl-bubbled', { is_bubbled: true, completed_at: null, bubble_up_at: '2026-01-01T00:00:00Z' });
    mountFocused(card, readingListCardRowConfig);

    expect(runAction('d')).toBe(true);
    const notifications = useNotificationList().value;
    expect(notifications).toHaveLength(1);
    expect(notifications[0]).toMatchObject({ message: 'Naar nog te lezen', actionLabel: 'Ongedaan maken' });

    patchMutate.mockClear();
    expect(undoLatest()).toBe(true);
    expect(patchMutate).toHaveBeenCalledWith({ id: 'rl-bubbled', bubble_up_at: '2026-01-01T00:00:00Z' });
  });

  it('"d" toggle-read (read -> unread) shows a "Naar nog te lezen" notification whose undo restores completed_at', () => {
    const card = cardWithId('rl-read', { completed_at: '2026-04-27T00:00:00Z', is_bubbled: false });
    mountFocused(card, readingListCardRowConfig);

    expect(runAction('d')).toBe(true);
    const notifications = useNotificationList().value;
    expect(notifications).toHaveLength(1);
    expect(notifications[0]).toMatchObject({ message: 'Naar nog te lezen', actionLabel: 'Ongedaan maken' });

    patchMutate.mockClear();
    expect(undoLatest()).toBe(true);
    expect(patchMutate).toHaveBeenCalledWith({ id: 'rl-read', completed_at: '2026-04-27T00:00:00Z' });
  });

  it('"l" to-backlog-new shows a "Naar backlog" notification whose undo clears viewed_at back through the patch endpoint', () => {
    const card = cardWithId('inbox-new', { started_at: null, viewed_at: null, completed_at: null });
    mountFocused(card, todoCardRowConfig);

    expect(runAction('l')).toBe(true);
    const notifications = useNotificationList().value;
    expect(notifications).toHaveLength(1);
    expect(notifications[0]).toMatchObject({ message: 'Naar backlog', actionLabel: 'Ongedaan maken' });

    expect(undoLatest()).toBe(true);
    // mark-viewed has no reverse endpoint; the undo goes through patch's
    // tri-state viewed_at instead (explicit null resets the card to Nieuw).
    expect(patchMutate).toHaveBeenCalledWith({ id: 'inbox-new', viewed_at: null });
  });

  it('"l" to-backlog-other shows a "Naar backlog" notification whose undo restores the prior stage', () => {
    const card = cardWithId('inbox-doe-nu', {
      started_at: '2026-04-27T00:00:00Z', viewed_at: '2026-04-27T00:00:00Z', completed_at: null,
    });
    mountFocused(card, todoCardRowConfig);

    expect(runAction('l')).toBe(true);
    const notifications = useNotificationList().value;
    expect(notifications).toHaveLength(1);
    expect(notifications[0]).toMatchObject({ message: 'Naar backlog', actionLabel: 'Ongedaan maken' });

    patchMutate.mockClear();
    expect(undoLatest()).toBe(true);
    expect(patchMutate).toHaveBeenCalledWith({
      id: 'inbox-doe-nu', started_at: '2026-04-27T00:00:00Z', completed_at: null, bubble_up_at: null,
      viewed_at: '2026-04-27T00:00:00Z',
    });
  });

  it('"v" (complete) does not get a second notification on top of its own - the message stays "Voltooid"', async () => {
    const card = cardWithId('inbox-1', { completed_at: null, source: 'mattermost' });
    mountFocused(card, todoCardRowConfig);

    expect(runAction('v')).toBe(true);
    await vi.waitFor(() => {
      const notifications = useNotificationList().value;
      expect(notifications).toHaveLength(1);
      expect(notifications[0].message).toBe('Voltooid');
    });
  });

  it('"v" (toggle-read, unread -> read) does not get a second notification - the message stays "Markeer als gelezen"', async () => {
    const card = cardWithId('rl-1', { completed_at: null, source: 'mattermost' });
    mountFocused(card, readingListCardRowConfig);

    expect(runAction('v')).toBe(true);
    await vi.waitFor(() => {
      const notifications = useNotificationList().value;
      expect(notifications).toHaveLength(1);
      expect(notifications[0].message).toBe('Markeer als gelezen');
    });
  });

  // A reading-list card can be both bubbled and read at once: toggle-read's
  // show() is unconditional, so the button is offered even on a bubbled
  // card, and clicking it sets completed_at without touching bubble_up_at.
  it('"b" shows no notification - the popover owns the interaction, nothing has changed yet', () => {
    const card = cardWithId('inbox-1', { completed_at: null });
    mountFocused(card, todoCardRowConfig);

    expect(runOpenBubblePopover()).toBe(true);
    expect(useNotificationList().value).toHaveLength(0);
  });

  it('"w" shows a "Naar leeslijst" notification whose undo restores track/started_at/completed_at', () => {
    const card = cardWithId('inbox-1', {
      track: 'todo', started_at: '2026-04-27T00:00:00Z', completed_at: null,
    });
    mountFocused(card, todoCardRowConfig);

    expect(runSwitchTrack()).toBe(true);
    const notifications = useNotificationList().value;
    expect(notifications).toHaveLength(1);
    expect(notifications[0]).toMatchObject({ message: 'Naar leeslijst', actionLabel: 'Ongedaan maken' });

    patchMutate.mockClear();
    expect(undoLatest()).toBe(true);
    expect(patchMutate).toHaveBeenCalledWith({
      id: 'inbox-1', track: 'todo', started_at: '2026-04-27T00:00:00Z', completed_at: null,
    });
  });

  it('"w" shows a "Naar Nog te doen" notification whose undo restores the reading-list track', () => {
    const card = cardWithId('rl-1', {
      track: 'reading_list', started_at: null, completed_at: '2026-04-27T00:00:00Z',
    });
    mountFocused(card, readingListCardRowConfig);

    expect(runSwitchTrack()).toBe(true);
    const notifications = useNotificationList().value;
    expect(notifications).toHaveLength(1);
    expect(notifications[0]).toMatchObject({ message: 'Naar Nog te doen', actionLabel: 'Ongedaan maken' });

    patchMutate.mockClear();
    expect(undoLatest()).toBe(true);
    expect(patchMutate).toHaveBeenCalledWith({
      id: 'rl-1', track: 'reading_list', started_at: null, completed_at: '2026-04-27T00:00:00Z',
    });
  });

  it('"d" on a card that is both bubbled and read pops the bubble, matching the pop-bubble button', () => {
    const card = cardWithId('rl-bubbled-read', {
      is_bubbled: true, completed_at: '2026-04-27T00:00:00Z', bubble_up_at: '2026-01-01T00:00:00Z',
    });
    mountFocused(card, readingListCardRowConfig);

    expect(runAction('d')).toBe(true);
    expect(patchMutate).toHaveBeenCalledWith({ id: 'rl-bubbled-read', bubble_up_at: null });
    const notifications = useNotificationList().value;
    expect(notifications[0]).toMatchObject({ message: 'Naar nog te lezen' });
  });
});

describe('CardRow keyboard action bridge - focus advance', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(hooks.usePatchCard).mockReturnValue({
      mutate: vi.fn(),
      isPending: ref(false),
    } as unknown as ReturnType<typeof hooks.usePatchCard>);
    vi.mocked(hooks.useCancelCleanup).mockReturnValue({
      mutateAsync: vi.fn().mockResolvedValue(undefined),
    } as unknown as ReturnType<typeof hooks.useCancelCleanup>);
    vi.mocked(hooks.useMarkViewed).mockReturnValue({
      mutate: vi.fn(),
      isPending: ref(false),
    } as unknown as ReturnType<typeof hooks.useMarkViewed>);
    vi.mocked(hooks.useRetryCleanup).mockReturnValue({
      mutate: vi.fn(),
      isPending: ref(false),
    } as unknown as ReturnType<typeof hooks.useRetryCleanup>);
    vi.mocked(hooks.useSettings).mockReturnValue({
      data: computed(() => ({ open_links_in_desktop_app: false })),
    } as unknown as ReturnType<typeof hooks.useSettings>);
    vi.mocked(hooks.useAccounts).mockReturnValue({
      data: computed(() => ({ accounts: [mkAccount()] })),
      isLoading: ref(false),
    } as unknown as ReturnType<typeof hooks.useAccounts>);
  });

  afterEach(() => {
    _resetCardActionBridgeForTests();
    _resetStatusNotificationForTests();
    _resetNotificationsForTests();
    document.body.innerHTML = '';
  });

  function mountGroup(cards: Card[], config: CardRowConfig) {
    const Host = defineComponent({
      setup() {
        const container = ref<HTMLElement | null>(null);
        useCardKeyboardNav({ containerRef: container, getGroups: () => [{ cardIds: cards.map((c) => c.id) }] });
        return () => h(
          'div',
          { ref: container },
          cards.map((c) => h(CardRow, { key: c.id, card: c, config, content: makeLookup(), onOpen: () => {} })),
        );
      },
    });
    return mount(Host, { attachTo: document.body });
  }

  function elFor(id: string): HTMLElement {
    const el = document.querySelector<HTMLElement>(`[data-card-id="${id}"]`);
    if (!el) throw new Error(`card ${id} not found`);
    return el;
  }

  it('after "v" on the middle of three cards, focus lands on what is now the next card', () => {
    const cards = ['a', 'b', 'c'].map((id) => ({ ...makeCard(makeSourceData()), id, completed_at: null }));
    const wrapper = mountGroup(cards, todoCardRowConfig);
    elFor('b').focus();

    runAction('v');

    expect(document.activeElement).toBe(elFor('c'));
    wrapper.unmount();
  });

  it('after "v" on the last of three cards, focus lands on the previous one', () => {
    const cards = ['a', 'b', 'c'].map((id) => ({ ...makeCard(makeSourceData()), id, completed_at: null }));
    const wrapper = mountGroup(cards, todoCardRowConfig);
    elFor('c').focus();

    runAction('v');

    expect(document.activeElement).toBe(elFor('b'));
    wrapper.unmount();
  });

  it('with one card left, "v" does not throw and leaves focus where it can', () => {
    const cards = [{ ...makeCard(makeSourceData()), id: 'only', completed_at: null }];
    const wrapper = mountGroup(cards, todoCardRowConfig);
    elFor('only').focus();

    expect(() => runAction('v')).not.toThrow();

    wrapper.unmount();
  });

  it('after "w" on the middle of three cards, focus lands on what is now the next card', () => {
    const cards = ['a', 'b', 'c'].map((id) => ({ ...makeCard(makeSourceData()), id, track: 'todo' as const, completed_at: null }));
    const wrapper = mountGroup(cards, todoCardRowConfig);
    elFor('b').focus();

    runSwitchTrack();

    expect(document.activeElement).toBe(elFor('c'));
    wrapper.unmount();
  });

  it('"b" does not advance focus - the popover owns the interaction', () => {
    const cards = ['a', 'b', 'c'].map((id) => ({ ...makeCard(makeSourceData()), id, completed_at: null }));
    const wrapper = mountGroup(cards, todoCardRowConfig);
    elFor('b').focus();

    runOpenBubblePopover();

    expect(document.activeElement).toBe(elFor('b'));
    wrapper.unmount();
  });
});

describe('CardRow body clamp', () => {
  // happy-dom lays nothing out, so the body's height is whatever this says.
  let bodyHeight = 0;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(hooks.usePatchCard).mockReturnValue({
      mutate: vi.fn(),
      isPending: ref(false),
    } as unknown as ReturnType<typeof hooks.usePatchCard>);
    vi.mocked(hooks.useCancelCleanup).mockReturnValue({
      mutateAsync: vi.fn(),
    } as unknown as ReturnType<typeof hooks.useCancelCleanup>);
    vi.mocked(hooks.useMarkViewed).mockReturnValue({
      mutate: vi.fn(),
      isPending: ref(false),
    } as unknown as ReturnType<typeof hooks.useMarkViewed>);
    vi.mocked(hooks.useRetryCleanup).mockReturnValue({
      mutate: vi.fn(),
      isPending: ref(false),
    } as unknown as ReturnType<typeof hooks.useRetryCleanup>);
    vi.mocked(hooks.useSettings).mockReturnValue({
      data: computed(() => ({ open_links_in_desktop_app: false })),
    } as unknown as ReturnType<typeof hooks.useSettings>);
    vi.mocked(hooks.useAccounts).mockReturnValue({
      data: computed(() => ({ accounts: [mkAccount()] })),
      isLoading: ref(false),
    } as unknown as ReturnType<typeof hooks.useAccounts>);
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(() => bodyHeight);
    const realStyle = window.getComputedStyle.bind(window);
    vi.spyOn(window, 'getComputedStyle').mockImplementation(
      (el) => ({ ...realStyle(el), lineHeight: '20px' }) as CSSStyleDeclaration,
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
    _resetUnfoldedForTests();
  });

  it('measures the clamp once a row mounted hidden is shown', async () => {
    bodyHeight = 0;
    const wrapper = mount(CardRow, {
      props: {
        card: makeCard(makeSourceData()),
        config: readingListCardRowConfig,
        content: makeLookup(),
        onOpen: () => {},
        hidden: true,
      },
    });
    await wrapper.vm.$nextTick();

    bodyHeight = 400;
    await wrapper.setProps({ hidden: false });
    await wrapper.vm.$nextTick();

    expect((wrapper.find('.wg-prose-clamped').element as HTMLElement).style.maxHeight).toBe('240px');
  });

  // The list is not there while the reader is at a message.
  it('leaves a message in full for when the list comes back', async () => {
    bodyHeight = 400;
    const show = () => mount(CardRow, {
      props: {
        card: makeCard(makeSourceData()),
        config: readingListCardRowConfig,
        content: makeLookup(),
        onOpen: () => {},
      },
    });
    const wrapper = show();
    await wrapper.vm.$nextTick();
    await wrapper.get('nldd-button[text="Meer lezen"]').trigger('click');
    wrapper.unmount();

    const back = show();
    await back.vm.$nextTick();
    expect((back.find('.wg-prose-clamped').element as HTMLElement).style.maxHeight).toBe('none');
    expect(back.find('nldd-button[text="Inklappen"]').exists()).toBe(true);
  });
});
