import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query';
import { flushPromises, mount } from '@vue/test-utils';
import { type Mock, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h } from 'vue';

// Capture delayed sends so tests control when (and whether) fire() runs,
// mirroring the real 10s undo window.
interface CapturedSend {
  key: string;
  fire: () => Promise<unknown>;
  onCancel: () => void;
  onError: (err: unknown) => void;
}
let delayedSends: CapturedSend[] = [];
vi.mock('../../lib/delayedSend', () => ({
  scheduleDelayedSend: (args: CapturedSend) => {
    delayedSends.push(args);
  },
  cancelDelayedSend: () => false,
  SEND_UNDO_WINDOW_MS: 10_000,
}));

async function fireLast(): Promise<void> {
  const send = delayedSends.at(-1);
  if (!send) throw new Error('no delayed send scheduled');
  await send.fire().catch(send.onError);
}

// Same treatment for the discard window: the DELETE only leaves once fire() runs.
interface CapturedDiscard {
  key: string;
  fire: () => Promise<unknown>;
  onUndo?: () => void;
  onError?: (err: unknown) => void;
}
let delayedDiscards: CapturedDiscard[] = [];
vi.mock('../../lib/delayedDiscard', () => ({
  scheduleDelayedDiscard: (args: CapturedDiscard) => {
    delayedDiscards.push(args);
  },
  cancelDelayedDiscard: () => false,
  discardKeyFor: (d: { id: string; card_id: string | null }) =>
    d.card_id ? `card:${d.card_id}` : `nm:${d.id}`,
  DISCARD_UNDO_WINDOW_MS: 10_000,
}));

async function fireLastDiscard(): Promise<void> {
  const discard = delayedDiscards.at(-1);
  if (!discard) throw new Error('no delayed discard scheduled');
  await discard.fire().catch(discard.onError);
}

vi.mock('../toast', () => ({
  toastBus: { add: vi.fn() },
}));

// MarkdownEditor -> plain textarea driving onChange.
vi.mock('./MarkdownEditor.vue', () => ({
  default: defineComponent({
    name: 'MarkdownEditor',
    props: ['value', 'onChange', 'onReady', 'placeholder', 'tasks'],
    setup(props) {
      return () =>
        h('textarea', {
          'data-testid': 'editor',
          value: props.value,
          onInput: (e: Event) => props.onChange?.((e.target as HTMLTextAreaElement).value),
        });
    },
  }),
}));

// TargetPicker -> a stub with a button that selects a fixed channel target.
vi.mock('./TargetPicker.vue', () => ({
  default: defineComponent({
    name: 'TargetPicker',
    props: ['accountId', 'modelValue'],
    emits: ['update:modelValue'],
    setup(_props, { emit }) {
      return () =>
        h('button', {
          'data-testid': 'pick-target',
          onClick: () =>
            emit('update:modelValue', {
              kind: 'channel',
              display_name: 'Town Square',
              channel_id: 'c-26chars',
              channel_type: 'O',
              team_id: null,
              team_display_name: 'Dev',
              mm_user_id: null,
              username: null,
              avatar_version: 0,
              last_viewed_at: 0,
              last_post_at: 0,
            }),
        });
    },
  }),
}));

// SendButton -> two plain buttons so tests can hit onSend/onSchedule directly
// (the real chevron routes through SchedulePopover).
vi.mock('./SendButton.vue', () => ({
  default: defineComponent({
    name: 'SendButton',
    props: ['onSend', 'onSchedule', 'disabled', 'scheduleDisabledReason', 'isSending', 'newMessage'],
    setup(props) {
      return () => [
        h(
          'button',
          {
            'data-testid': 'send',
            disabled: props.disabled,
            onClick: () => props.onSend?.(),
          },
          'Verzend',
        ),
        h(
          'button',
          {
            'data-testid': 'schedule',
            onClick: () => props.onSchedule?.({ iso: '2030-01-01T10:00:00.000Z' }),
          },
          'Inplannen',
        ),
      ];
    },
  }),
}));

vi.mock('../../api/client', () => ({
  api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
  ApiError: class extends Error {},
}));

import { api } from '../../api/client';
import { _resetPendingDraftsForTests, isDraftPending } from '../../lib/pendingDrafts';
import { useComposer } from '../../stores/composer';
import { toastBus } from '../toast';
import ComposeOverlay from './ComposeOverlay.vue';

const composerStore = useComposer();

function mountOverlay() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return mount(ComposeOverlay, {
    props: { open: true },
    global: { plugins: [[VueQueryPlugin, { queryClient: qc }]] },
    attachTo: document.body,
  });
}

function draftDeletes(): string[] {
  return (api.delete as Mock).mock.calls
    .map((c) => c[0] as string)
    .filter((url) => url.startsWith('/api/new-message-draft/'));
}

function draftCreates(): Record<string, unknown>[] {
  return (api.post as Mock).mock.calls
    .filter((c) => c[0] === '/api/new-message-draft')
    .map((c) => c[1] as Record<string, unknown>);
}

beforeEach(() => {
  delayedSends = [];
  delayedDiscards = [];
  _resetPendingDraftsForTests();
  // Reset the module-level composer store (draftId lingers across tests).
  composerStore.open();
  composerStore.close();
  (api.get as Mock).mockImplementation((url: string) => {
    if (url.includes('/api/accounts')) {
      return Promise.resolve({
        accounts: [
          { id: 'acc-1', provider: 'mattermost', connected: true, base_url: 'https://mm', label: 'MM', status: 'ok', status_detail: null, username: 'me', last_verified_at: null },
        ],
      });
    }
    if (url.includes('/api/new-message-draft')) return Promise.resolve(null);
    return Promise.resolve({ items: [] });
  });
  (api.post as Mock).mockImplementation((url: string, body: Record<string, unknown> = {}) => {
    if (url === '/api/new-message-draft') return Promise.resolve({ id: 'nmd-1', files: [], ...body });
    return Promise.resolve({ post_id: 'p1', channel_id: 'c-26chars' });
  });
  (api.delete as Mock).mockResolvedValue(undefined);
  (api.put as Mock).mockResolvedValue({});
});

afterEach(() => {
  vi.clearAllMocks();
  document.body.replaceChildren();
});

/** Pick the target, type a message and let the autosave create concept nmd-1. */
async function composeMessage(wrapper: ReturnType<typeof mountOverlay>, text = 'hallo team') {
  await flushPromises();
  await wrapper.get('[data-testid="pick-target"]').trigger('click');
  await wrapper.get('[data-testid="editor"]').setValue(text);
  // Real debounce (500ms); fake timers deadlock flushPromises here.
  await new Promise((r) => setTimeout(r, 600));
  await flushPromises();
}

describe('ComposeOverlay', () => {
  it('send-now posts to /api/messages with the chosen target and content', async () => {
    const wrapper = mountOverlay();
    await composeMessage(wrapper);

    await wrapper.get('[data-testid="send"]').trigger('click');
    await fireLast();
    await flushPromises();

    const messageCall = (api.post as Mock).mock.calls.find((c) => c[0] === '/api/messages');
    expect(messageCall).toBeTruthy();
    expect(messageCall![1]).toMatchObject({
      account_id: 'acc-1',
      content: 'hallo team',
      channel_id: 'c-26chars',
      dm_user_id: null,
      pending_post_id: expect.any(String),
    });
    // A real send drops the concept, by id.
    expect(draftDeletes()).toContain('/api/new-message-draft/nmd-1');
    expect(wrapper.emitted('close')).toBeTruthy();
  });

  it('keeps the concept alive through the undo window; only a successful send deletes it', async () => {
    const wrapper = mountOverlay();
    await composeMessage(wrapper);

    await wrapper.get('[data-testid="send"]').trigger('click');
    await flushPromises();

    // Click time: the concept survives as the safety net, locked against edits.
    expect(draftDeletes()).toEqual([]);
    expect(isDraftPending('nmd-1')).toBe(true);
    composerStore.open('nmd-1');
    expect(composerStore.isOpen.value).toBe(false);
    // No autosave PUT may land once the send consumed the draft.
    expect(api.put).not.toHaveBeenCalled();

    await fireLast();
    await flushPromises();
    expect(draftDeletes()).toContain('/api/new-message-draft/nmd-1');
    expect(isDraftPending('nmd-1')).toBe(false);
  });

  it('a failed send keeps the concept and shows an error toast', async () => {
    (api.post as Mock).mockImplementation((url: string, body: Record<string, unknown> = {}) =>
      url === '/api/messages'
        ? Promise.reject(new Error('boom'))
        : Promise.resolve({ id: 'nmd-1', files: [], ...body }),
    );
    const wrapper = mountOverlay();
    await composeMessage(wrapper);
    const createsBefore = draftCreates().length;

    await wrapper.get('[data-testid="send"]').trigger('click');
    await fireLast();
    await flushPromises();

    // The concept is neither deleted nor re-created; it is simply unlocked again.
    expect(draftDeletes()).toEqual([]);
    expect(draftCreates().length).toBe(createsBefore);
    expect(isDraftPending('nmd-1')).toBe(false);
    expect(toastBus.add).toHaveBeenCalledWith(
      expect.objectContaining({ variant: 'error', message: expect.stringMatching(/mislukt/i) }),
    );
  });

  it('a send while the autosave-create is in flight adopts the row and drops it after success', async () => {
    let resolveCreate!: (v: unknown) => void;
    (api.post as Mock).mockImplementation((url: string) => {
      if (url === '/api/new-message-draft') {
        return new Promise((r) => {
          resolveCreate = r;
        });
      }
      return Promise.resolve({ post_id: 'p1', channel_id: 'c-26chars' });
    });
    const wrapper = mountOverlay();
    await composeMessage(wrapper, 'snel bericht');

    // The create POST is still pending when the user hits Verzend.
    await wrapper.get('[data-testid="send"]').trigger('click');
    await fireLast();
    await flushPromises();

    resolveCreate({ id: 'nmd-9', files: [], content: 'snel bericht' });
    await flushPromises();

    // The late-created row would be an orphan copy of a delivered message.
    expect(draftDeletes()).toContain('/api/new-message-draft/nmd-9');
  });

  it('a stale autosave timer from a closed session cannot write to the next concept', async () => {
    const wrapper = mountOverlay();
    await flushPromises();
    await wrapper.get('[data-testid="editor"]').setValue('oud');

    // Close inside the 500ms debounce window and reopen a different concept.
    await wrapper.setProps({ open: false });
    composerStore.open('nmd-b');
    await wrapper.setProps({ open: true });
    await new Promise((r) => setTimeout(r, 700));
    await flushPromises();

    expect(api.put).not.toHaveBeenCalled();
    expect(draftCreates().some((b) => b.content === 'oud')).toBe(false);
  });

  it('scheduling deletes the concept captured at request time, not whatever is open on response', async () => {
    let resolveSched!: (v: unknown) => void;
    (api.post as Mock).mockImplementation((url: string, body: Record<string, unknown> = {}) => {
      if (url === '/api/new-message-draft') return Promise.resolve({ id: 'nmd-1', files: [], ...body });
      if (url === '/api/scheduled-posts') {
        return new Promise((r) => {
          resolveSched = r;
        });
      }
      return Promise.resolve({ post_id: 'p1', channel_id: 'c-26chars' });
    });
    const wrapper = mountOverlay();
    await composeMessage(wrapper);

    await wrapper.get('[data-testid="schedule"]').trigger('click');
    await flushPromises();

    // The user closes the overlay during the slow request and opens concept B.
    await wrapper.setProps({ open: false });
    composerStore.open('nmd-b');
    await wrapper.setProps({ open: true });
    await flushPromises();

    resolveSched({ id: 'sp-1', card_id: null });
    await flushPromises();

    expect(draftDeletes()).toContain('/api/new-message-draft/nmd-1');
    expect(draftDeletes()).not.toContain('/api/new-message-draft/nmd-b');
    // The session that now shows concept B is left alone.
    expect(wrapper.emitted('close')).toBeFalsy();
  });

  it('blocks Verzend and repeat scheduling while a schedule request is in flight', async () => {
    let resolveSched!: (v: unknown) => void;
    (api.post as Mock).mockImplementation((url: string, body: Record<string, unknown> = {}) => {
      if (url === '/api/new-message-draft') return Promise.resolve({ id: 'nmd-1', files: [], ...body });
      if (url === '/api/scheduled-posts') {
        return new Promise((r) => {
          resolveSched = r;
        });
      }
      return Promise.resolve({ post_id: 'p1', channel_id: 'c-26chars' });
    });
    const wrapper = mountOverlay();
    await composeMessage(wrapper);

    await wrapper.get('[data-testid="schedule"]').trigger('click');
    await flushPromises();
    expect(wrapper.get('[data-testid="send"]').attributes('disabled')).toBeDefined();

    // Impatient clicks while the POST is pending must not fire anything extra.
    await wrapper.get('[data-testid="schedule"]').trigger('click');
    await wrapper.get('[data-testid="send"]').trigger('click');
    await flushPromises();
    const schedulePosts = (api.post as Mock).mock.calls.filter((c) => c[0] === '/api/scheduled-posts');
    expect(schedulePosts.length).toBe(1);
    expect(delayedSends.length).toBe(0);

    resolveSched({ id: 'sp-1', card_id: null });
    await flushPromises();
    expect(wrapper.emitted('close')).toBeTruthy();
  });

  it('reuses the idempotency key when retrying an unchanged schedule; an edit mints a new one', async () => {
    (api.post as Mock).mockImplementation((url: string, body: Record<string, unknown> = {}) => {
      if (url === '/api/new-message-draft') return Promise.resolve({ id: 'nmd-1', files: [], ...body });
      if (url === '/api/scheduled-posts') return Promise.reject(new Error('boom'));
      return Promise.resolve({ post_id: 'p1', channel_id: 'c-26chars' });
    });
    const wrapper = mountOverlay();
    await composeMessage(wrapper);

    await wrapper.get('[data-testid="schedule"]').trigger('click');
    await flushPromises();
    await wrapper.get('[data-testid="schedule"]').trigger('click');
    await flushPromises();

    const bodies = (api.post as Mock).mock.calls
      .filter((c) => c[0] === '/api/scheduled-posts')
      .map((c) => c[1] as { idempotency_key?: string });
    expect(bodies.length).toBe(2);
    expect(bodies[0].idempotency_key).toEqual(expect.any(String));
    expect(bodies[1].idempotency_key).toBe(bodies[0].idempotency_key);

    // Changing the content makes it a new logical message.
    await wrapper.get('[data-testid="editor"]').setValue('hallo team, aangepast');
    await flushPromises();
    await wrapper.get('[data-testid="schedule"]').trigger('click');
    await flushPromises();
    const third = (api.post as Mock).mock.calls
      .filter((c) => c[0] === '/api/scheduled-posts')
      .map((c) => c[1] as { idempotency_key?: string })[2];
    expect(third.idempotency_key).toEqual(expect.any(String));
    expect(third.idempotency_key).not.toBe(bodies[0].idempotency_key);
  });

  it('disables send until a target and body are present', async () => {
    const wrapper = mountOverlay();
    await flushPromises();
    // No target yet -> the send action is disabled.
    expect(wrapper.get('[data-testid="send"]').attributes('disabled')).toBeDefined();
  });

  it('adds a dropped file as an attachment (drag-and-drop)', async () => {
    // uploadOutgoingFile posts via raw fetch, not the mocked api client.
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ ref: 'r-1', name: 'big.zip', size: 3, mime: 'application/zip' }),
    });
    vi.stubGlobal('fetch', fetchMock);
    const wrapper = mountOverlay();
    await flushPromises();

    await wrapper.get('[data-testid="compose-fields"]').trigger('drop', {
      dataTransfer: { files: [new File(['zip'], 'big.zip', { type: 'application/zip' })] },
    });
    await flushPromises();

    // The drop reached the shared attachment layer: the file was uploaded and
    // shows up as a chip.
    expect(fetchMock).toHaveBeenCalledWith('/api/outgoing-files', expect.objectContaining({ method: 'POST' }));
    expect(wrapper.text()).toContain('big.zip');
    vi.unstubAllGlobals();
  });

  it('shows the dropzone overlay only while a file is dragged over', async () => {
    const wrapper = mountOverlay();
    await flushPromises();
    const fields = wrapper.get('[data-testid="compose-fields"]');

    // Not dragging: no overlay (guards the ref-unwrap bug where a ref read off a
    // plain composable object stays truthy and the overlay never hides).
    expect(wrapper.text()).not.toContain('Sleep hier de bijlagen');

    await fields.trigger('dragenter', { dataTransfer: { types: ['Files'] } });
    expect(wrapper.text()).toContain('Sleep hier de bijlagen');

    await fields.trigger('drop', { dataTransfer: { files: [] } });
    expect(wrapper.text()).not.toContain('Sleep hier de bijlagen');
  });

  it('names the Server select for assistive tech (aria-label crosses the shadow boundary)', async () => {
    // Two accounts, otherwise the Server field does not render at all.
    (api.get as Mock).mockImplementation((url: string) => {
      if (url.includes('/api/accounts')) {
        return Promise.resolve({
          accounts: [
            { id: 'acc-1', provider: 'mattermost', connected: true, base_url: 'https://mm1', label: 'MM 1', status: 'ok', status_detail: null, username: 'me', last_verified_at: null },
            { id: 'acc-2', provider: 'mattermost', connected: true, base_url: 'https://mm2', label: 'MM 2', status: 'ok', status_detail: null, username: 'me', last_verified_at: null },
          ],
        });
      }
      if (url.includes('/api/new-message-draft')) return Promise.resolve(null);
      return Promise.resolve({ items: [] });
    });
    const wrapper = mountOverlay();
    await flushPromises();
    expect(wrapper.get('select').attributes('aria-label')).toBe('Server');
  });

  it('surfaces a failed autosave and clears the indicator once saving works again', async () => {
    (api.post as Mock).mockImplementation((url: string) =>
      url === '/api/new-message-draft'
        ? Promise.reject(new Error('boom'))
        : Promise.resolve({ post_id: 'p1', channel_id: 'c-26chars' }),
    );
    const wrapper = mountOverlay();
    await flushPromises();
    await wrapper.get('[data-testid="editor"]').setValue('tekst die bewaard moet blijven');
    // Real debounce (500ms); fake timers deadlock flushPromises here.
    await new Promise((r) => setTimeout(r, 700));
    await flushPromises();
    expect(wrapper.text()).toContain('Opslaan mislukt');

    // The backend recovers: the next debounced save clears the indicator.
    (api.post as Mock).mockImplementation((url: string, body: Record<string, unknown> = {}) => {
      if (url === '/api/new-message-draft') return Promise.resolve({ id: 'nmd-1', files: [], ...body });
      return Promise.resolve({ post_id: 'p1', channel_id: 'c-26chars' });
    });
    await wrapper.get('[data-testid="editor"]').setValue('tekst die bewaard moet blijven, meer');
    await new Promise((r) => setTimeout(r, 700));
    await flushPromises();
    expect(wrapper.text()).not.toContain('Opslaan mislukt');
  });

  it('weggooien closes the overlay and deletes the concept once the undo window passes', async () => {
    const wrapper = mountOverlay();
    await composeMessage(wrapper);

    // The only nldd-button in the modal is the discard one (the toolbar uses
    // icon-buttons and SendButton is stubbed).
    expect(wrapper.get('nldd-button').attributes('text')).toBe('Weggooien');
    await wrapper.get('nldd-button').trigger('click');
    await flushPromises();

    // Click time: the row is only hidden, the DELETE still waits out the window.
    expect(delayedDiscards.map((d) => d.key)).toEqual(['nm:nmd-1']);
    expect(draftDeletes()).toEqual([]);
    expect(wrapper.emitted('close')).toBeTruthy();

    await fireLastDiscard();
    await flushPromises();
    expect(draftDeletes()).toContain('/api/new-message-draft/nmd-1');
  });

  it('weggooien on a composer that never persisted anything only closes it', async () => {
    const wrapper = mountOverlay();
    await flushPromises();

    await wrapper.get('nldd-button').trigger('click');
    // Past the autosave debounce: nothing may be created and then deleted either.
    await new Promise((r) => setTimeout(r, 700));
    await flushPromises();

    expect(delayedDiscards).toEqual([]);
    expect(draftDeletes()).toEqual([]);
    expect(draftCreates()).toEqual([]);
    expect(wrapper.emitted('close')).toBeTruthy();
  });

  it('weggooien while the autosave-create is in flight discards the row it creates', async () => {
    let resolveCreate!: (v: unknown) => void;
    (api.post as Mock).mockImplementation((url: string) => {
      if (url === '/api/new-message-draft') {
        return new Promise((r) => {
          resolveCreate = r;
        });
      }
      return Promise.resolve({ post_id: 'p1', channel_id: 'c-26chars' });
    });
    const wrapper = mountOverlay();
    await composeMessage(wrapper, 'weg ermee');

    await wrapper.get('nldd-button').trigger('click');
    await flushPromises();
    expect(delayedDiscards).toEqual([]);
    expect(wrapper.emitted('close')).toBeTruthy();

    // App.vue answers `close` by unsetting `open`, which bumps the composer's
    // session. Without mirroring that here the test would pass on a code path
    // the browser can never reach.
    await wrapper.setProps({ open: false });
    await flushPromises();

    resolveCreate({ id: 'nmd-9', files: [], content: 'weg ermee' });
    await flushPromises();

    expect(delayedDiscards.map((d) => d.key)).toEqual(['nm:nmd-9']);
    await fireLastDiscard();
    await flushPromises();
    expect(draftDeletes()).toContain('/api/new-message-draft/nmd-9');
  });

  it('disables weggooien while a send is in flight', async () => {
    (api.post as Mock).mockImplementation((url: string, body: Record<string, unknown> = {}) => {
      if (url === '/api/new-message-draft') return Promise.resolve({ id: 'nmd-1', files: [], ...body });
      if (url === '/api/messages') return new Promise(() => {});
      return Promise.resolve({ post_id: 'p1', channel_id: 'c-26chars' });
    });
    const wrapper = mountOverlay();
    await composeMessage(wrapper);

    await wrapper.get('[data-testid="send"]').trigger('click');
    // The POST hangs, so the send stays pending: no throwing away mid-flight.
    void fireLast();
    await flushPromises();

    expect(wrapper.get('nldd-button').attributes('disabled')).toBeDefined();
    await wrapper.get('nldd-button').trigger('click');
    await flushPromises();
    expect(delayedDiscards).toEqual([]);
  });

  it('autosaves the first draft even when no draft exists yet', async () => {
    // Regression: the draft query resolves to null for a first-time user; the
    // autosave used to stay disabled (seeded never flipped) so the first draft
    // was never saved and never appeared under Concepten.
    const wrapper = mountOverlay();
    await flushPromises();
    await wrapper.get('[data-testid="editor"]').setValue('mijn eerste concept');
    // Real debounce (500ms); fake timers deadlock flushPromises here.
    await new Promise((r) => setTimeout(r, 700));
    await flushPromises();
    // The first autosave CREATES the concept (POST), not PUT.
    expect(draftCreates().some((b) => b.content === 'mijn eerste concept')).toBe(true);
  });
});
