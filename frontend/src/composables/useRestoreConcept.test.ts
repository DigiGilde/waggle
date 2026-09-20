import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ScheduledPost } from '../types/api';

const mutateMock = vi.fn();
vi.mock('../api/outgoingPosts', () => ({
  useCreateNewMessageDraft: () => ({ mutate: mutateMock }),
}));
vi.mock('../components/toast', () => ({
  toastBus: { add: vi.fn() },
}));
const composerOpenMock = vi.fn();
vi.mock('../stores/composer', () => ({
  useComposer: () => ({ open: composerOpenMock }),
}));

import { toastBus } from '../components/toast';
import { _resetRestoreConceptForTests, useRestoreConcept } from './useRestoreConcept';

interface MutateOptions {
  onSuccess: (draft: { id: string }) => void;
  onError: () => void;
  onSettled: () => void;
}

function makePost(overrides: Partial<ScheduledPost> = {}): ScheduledPost {
  return {
    id: 'post-1',
    card_id: null,
    account_id: 'acc-1',
    channel_id: 'ch-1',
    channel_type: 'O',
    channel_display_name: 'Town Square',
    team_display_name: 'Dev',
    state: 'failed',
    content: 'de aankondiging',
    scheduled_at: '2026-05-01T09:00:00.000Z',
    sequence: 0,
    abort_on_thread_change: false,
    mark_card_done_on_send: false,
    cancellation_reason: null,
    cancellation_detail: null,
    files: [{ ref: 'r-1', name: 'plan.pdf', size: 10, mime: 'application/pdf' }],
    sent_post_id: null,
    sending_attempts: 1,
    last_error: 'boom',
    last_attempt_at: null,
    created_at: '2026-04-27T00:00:00Z',
    updated_at: '2026-04-27T00:00:00Z',
    ...overrides,
  };
}

function lastMutateOptions(): MutateOptions {
  return mutateMock.mock.calls.at(-1)![1] as MutateOptions;
}

beforeEach(() => {
  vi.clearAllMocks();
  _resetRestoreConceptForTests();
});

describe('useRestoreConcept', () => {
  it('creates a new-message concept from the row: content, target and file refs', () => {
    const { restore } = useRestoreConcept();
    restore(makePost());
    expect(mutateMock).toHaveBeenCalledTimes(1);
    expect(mutateMock.mock.calls[0][0]).toEqual({
      content: 'de aankondiging',
      fileRefs: ['r-1'],
      accountId: 'acc-1',
      channelId: 'ch-1',
      channelType: 'O',
      channelDisplayName: 'Town Square',
      teamDisplayName: 'Dev',
    });
  });

  it('ignores card rows - those retry via their card draft', () => {
    const { restore } = useRestoreConcept();
    restore(makePost({ card_id: 'card-1' }));
    expect(mutateMock).not.toHaveBeenCalled();
  });

  // A card-less Postvak reply answers a thread (WDR-0011); a new-message
  // concept would post it loose in the channel.
  it('ignores a card-less reply - it is not a new message', () => {
    const { restore } = useRestoreConcept();
    restore(makePost({ card_id: null, root_id: 'root-1' }));
    expect(mutateMock).not.toHaveBeenCalled();
  });

  it('is pending while the create runs and refuses a second restore', () => {
    const { restore, restoreState } = useRestoreConcept();
    const post = makePost();
    restore(post);
    expect(restoreState(post.id)).toBe('pending');
    restore(post);
    expect(mutateMock).toHaveBeenCalledTimes(1);
  });

  it('marks the row restored on success, toasts towards Concepten, and never duplicates', () => {
    const { restore, restoreState } = useRestoreConcept();
    const post = makePost();
    restore(post);
    const opts = lastMutateOptions();
    opts.onSuccess({ id: 'nmd-7' });
    opts.onSettled();

    expect(restoreState(post.id)).toBe('restored');
    expect(toastBus.add).toHaveBeenCalledWith(
      expect.objectContaining({
        variant: 'success',
        message: expect.stringContaining('Concepten'),
        actionLabel: 'Open concept',
      }),
    );
    // The toast action reopens the freshly created concept in the composer.
    const spec = (toastBus.add as ReturnType<typeof vi.fn>).mock.calls[0][0] as {
      onAction: () => void;
    };
    spec.onAction();
    expect(composerOpenMock).toHaveBeenCalledWith('nmd-7');

    restore(post);
    expect(mutateMock).toHaveBeenCalledTimes(1);
  });

  it('returns to idle on failure (retry possible) and shows an error toast', () => {
    const { restore, restoreState } = useRestoreConcept();
    const post = makePost();
    restore(post);
    const opts = lastMutateOptions();
    opts.onError();
    opts.onSettled();

    expect(restoreState(post.id)).toBe('idle');
    expect(toastBus.add).toHaveBeenCalledWith(
      expect.objectContaining({ variant: 'error', message: expect.stringMatching(/mislukt/i) }),
    );
    restore(post);
    expect(mutateMock).toHaveBeenCalledTimes(2);
  });
});
