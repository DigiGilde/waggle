import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ScheduledPost } from '../types/api';

const { saveDraft, promote, createDraft, dismiss, composerOpen, notificationAdd } = vi.hoisted(() => ({
  saveDraft: vi.fn(),
  promote: vi.fn(),
  createDraft: vi.fn(),
  dismiss: vi.fn(),
  composerOpen: vi.fn(),
  notificationAdd: vi.fn(),
}));

vi.mock('../api/outgoingPosts', () => ({
  useSaveDraft: () => ({ mutateAsync: saveDraft }),
  useCreateNewMessageDraft: () => ({ mutateAsync: createDraft }),
  useDismissScheduled: () => ({ mutate: dismiss }),
}));
vi.mock('../api/promote', () => ({ usePromotePost: () => ({ mutateAsync: promote }) }));
vi.mock('../stores/composer', () => ({ useComposer: () => ({ open: composerOpen }) }));
vi.mock('../components/notifications', () => ({ notificationBus: { add: notificationAdd } }));

import { _resetOpenStoppedPostForTests, useOpenStoppedPost } from './useOpenStoppedPost';

function makePost(overrides: Partial<ScheduledPost> = {}): ScheduledPost {
  return {
    id: 'op-1',
    card_id: null,
    account_id: 'acc-1',
    channel_id: 'ch-1',
    channel_type: 'O',
    channel_display_name: 'Town Square',
    team_display_name: 'Dev',
    state: 'cancelled',
    content: 'mijn antwoord',
    scheduled_at: '2026-05-01T09:00:00.000Z',
    sequence: 0,
    abort_on_thread_change: true,
    mark_card_done_on_send: false,
    cancellation_reason: 'thread_changed',
    cancellation_detail: '1 nieuwe reactie sinds inplannen',
    files: [{ ref: 'r-1', name: 'plan.pdf', size: 10, mime: 'application/pdf' }],
    sent_post_id: null,
    sending_attempts: 0,
    last_error: null,
    last_attempt_at: null,
    created_at: '2026-04-27T00:00:00Z',
    updated_at: '2026-04-27T00:00:00Z',
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  _resetOpenStoppedPostForTests();
  saveDraft.mockResolvedValue({});
  promote.mockResolvedValue({ card: { id: 'card-new' }, created: true });
  createDraft.mockResolvedValue({ id: 'draft-1' });
});

describe('useOpenStoppedPost', () => {
  it('a card row: loads the text as the card draft, clears the row, opens the card', async () => {
    const openCard = vi.fn();
    await useOpenStoppedPost(openCard).open(makePost({ card_id: 'card-1', channel_id: null }));
    expect(promote).not.toHaveBeenCalled();
    expect(saveDraft).toHaveBeenCalledWith({ cardId: 'card-1', content: 'mijn antwoord', fileRefs: ['r-1'] });
    expect(dismiss).toHaveBeenCalledWith('op-1');
    expect(openCard).toHaveBeenCalledWith('card-1');
  });

  it('a Postvak reply: puts its thread root on the task list first, then goes the card way', async () => {
    const openCard = vi.fn();
    await useOpenStoppedPost(openCard).open(makePost({ root_id: 'root-1' }));
    expect(promote).toHaveBeenCalledWith({
      accountId: 'acc-1',
      channelId: 'ch-1',
      postId: 'root-1',
      destination: { track: 'todo', stage: 'doe-nu' },
    });
    expect(saveDraft).toHaveBeenCalledWith({ cardId: 'card-new', content: 'mijn antwoord', fileRefs: ['r-1'] });
    expect(dismiss).toHaveBeenCalledWith('op-1');
    expect(openCard).toHaveBeenCalledWith('card-new');
  });

  it('a new message: becomes a concept that opens in the composer', async () => {
    const openCard = vi.fn();
    await useOpenStoppedPost(openCard).open(makePost());
    expect(createDraft).toHaveBeenCalledWith({
      content: 'mijn antwoord',
      fileRefs: ['r-1'],
      accountId: 'acc-1',
      channelId: 'ch-1',
      channelType: 'O',
      channelDisplayName: 'Town Square',
      teamDisplayName: 'Dev',
    });
    expect(dismiss).toHaveBeenCalledWith('op-1');
    expect(composerOpen).toHaveBeenCalledWith('draft-1');
    expect(openCard).not.toHaveBeenCalled();
  });

  // Dismissing first would free the attachments before anything holds them.
  it('writes the draft before it clears the row', async () => {
    const order: string[] = [];
    saveDraft.mockImplementation(async () => { order.push('draft'); });
    dismiss.mockImplementation(() => { order.push('dismiss'); });
    await useOpenStoppedPost(vi.fn()).open(makePost({ card_id: 'card-1', channel_id: null }));
    expect(order).toEqual(['draft', 'dismiss']);
  });

  it('keeps the row and says why when opening fails', async () => {
    promote.mockRejectedValue(new Error('Dit kanaal is niet gevonden.'));
    const openCard = vi.fn();
    await useOpenStoppedPost(openCard).open(makePost({ root_id: 'root-1' }));
    expect(dismiss).not.toHaveBeenCalled();
    expect(openCard).not.toHaveBeenCalled();
    expect(notificationAdd).toHaveBeenCalledWith(expect.objectContaining({
      message: 'Dit kanaal is niet gevonden.',
      variant: 'critical',
    }));
  });

  it('ignores a second click while the first is under way', async () => {
    let finish!: () => void;
    saveDraft.mockReturnValue(new Promise<void>((r) => { finish = r; }));
    const { open, isOpening } = useOpenStoppedPost(vi.fn());
    const post = makePost({ card_id: 'card-1', channel_id: null });
    const first = open(post);
    expect(isOpening('op-1')).toBe(true);
    await open(post);
    finish();
    await first;
    expect(saveDraft).toHaveBeenCalledTimes(1);
    expect(isOpening('op-1')).toBe(false);
  });
});
