import { ref, computed } from 'vue';
import { mount } from '@vue/test-utils';
import { describe, it, expect, vi, beforeEach } from 'vitest';

import type { AccountStatusResponse, Card, MattermostSourceData } from '../../types/api';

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

vi.mock('./BubbleMenuButton.vue', () => ({
  default: { name: 'BubbleMenuButton', template: '<div />' },
}));
vi.mock('./MmSourceBreadcrumb.vue', () => ({
  default: { name: 'MmSourceBreadcrumb', template: '<div />' },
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
import { inboxCardRowConfig, notesCardRowConfig, readingListCardRowConfig } from './cardListConfig';

function makeSourceData(overrides: Partial<MattermostSourceData> = {}): MattermostSourceData {
  return {
    post_id: 'p1',
    channel_id: 'c1',
    channel_name: 'general',
    team_name: 'team',
    permalink: 'https://mm.example.com/team/pl/p1',
    author_username: 'sam',
    author_display_name: 'Sam Example',
    message: 'hello',
    posted_at: '2026-04-27T00:00:00Z',
    thread_root_id: null,
    ...overrides,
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

function mountRow(sd: MattermostSourceData, accountId: string | null = 'acc-1') {
  return mount(CardRow, {
    props: {
      card: makeCard(sd, accountId),
      config: readingListCardRowConfig,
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
    const wrapper = mountRow(makeSourceData({ author_id: 'u1' }), 'acc-1');
    const avatar = wrapper.find('nldd-avatar');
    expect(avatar.exists()).toBe(true);
    expect(avatar.attributes('src')).toContain('/api/mm/avatar/u1');
    expect(avatar.attributes('src')).toContain('account_id=acc-1');
  });

  it('omits src when author_id is absent (seed data), leaving the initials', () => {
    const wrapper = mountRow(makeSourceData({ author_id: undefined }));
    const avatar = wrapper.find('nldd-avatar');
    expect(avatar.attributes('src')).toBeUndefined();
    expect(avatar.attributes('initials')).toBe('SE');
  });

  it('omits src when the card has no account_id', () => {
    const wrapper = mountRow(makeSourceData({ author_id: 'u1' }), null);
    const avatar = wrapper.find('nldd-avatar');
    expect(avatar.attributes('src')).toBeUndefined();
    expect(avatar.attributes('initials')).toBe('SE');
  });

  it('is decorative: the author name sits next to it as text', () => {
    const wrapper = mountRow(makeSourceData({ author_id: 'u1' }), 'acc-1');
    const avatar = wrapper.find('nldd-avatar');
    expect(avatar.attributes('decorative')).toBeDefined();
    expect(wrapper.text()).toContain(avatar.attributes('name'));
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
        config: inboxCardRowConfig,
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

    const wrapper = mountRow(makeSourceData({ author_id: 'u1' }), 'acc-1');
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

    const wrapper = mountRow(makeSourceData({ author_id: 'u1' }), 'acc-2');
    const crumb = wrapper.findComponent({ name: 'MmSourceBreadcrumb' });
    expect(crumb.attributes('server')).toBe('Privé');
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
      props: { card, config: notesCardRowConfig, onOpen: () => {} },
    });
    expect(wrapper.text()).toContain('Even nakijken morgen');
    // The note is a headed block: the "Notitie" heading marks it off from
    // the message body.
    expect(wrapper.text()).toContain('Notitie');
  });

  it('renders no note text when the card has no note, even with config.showNotes true', () => {
    const card = { ...makeCard(makeSourceData()), notes: '' };
    const wrapper = mount(CardRow, {
      props: { card, config: notesCardRowConfig, onOpen: () => {} },
    });
    expect(wrapper.text()).not.toContain('Even nakijken morgen');
  });

  it('does not render the note when config.showNotes is false, even with a note present (reading list)', () => {
    const card = { ...makeCard(makeSourceData()), notes: 'Even nakijken morgen' };
    const wrapper = mount(CardRow, {
      props: { card, config: readingListCardRowConfig, onOpen: () => {} },
    });
    expect(wrapper.text()).not.toContain('Even nakijken morgen');
  });

  it('does not render the note when config.showNotes is false, even with a note present (inbox)', () => {
    const card = { ...makeCard(makeSourceData()), notes: 'Even nakijken morgen' };
    const wrapper = mount(CardRow, {
      props: { card, config: inboxCardRowConfig, onOpen: () => {} },
    });
    expect(wrapper.text()).not.toContain('Even nakijken morgen');
  });
});
