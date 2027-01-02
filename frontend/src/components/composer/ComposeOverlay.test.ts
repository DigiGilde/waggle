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

vi.mock('../notifications', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../notifications')>()),
  notificationBus: { add: vi.fn(), remove: vi.fn() },
}));

// The cleanup runs through the shared 10s delayed-discard window; capture it so
// the DELETE only leaves once fire() runs.
interface CapturedDiscard {
  key: string;
  silent?: boolean;
  fire: () => Promise<unknown>;
}
let delayedDiscards: CapturedDiscard[] = [];
let cancelledDiscards: string[] = [];
vi.mock('../../lib/delayedDiscard', () => ({
  scheduleDelayedDiscard: (args: CapturedDiscard) => {
    delayedDiscards.push(args);
  },
  cancelDelayedDiscard: (key: string) => {
    cancelledDiscards.push(key);
    return true;
  },
  discardKeyFor: (d: { id: string; card_id: string | null }) =>
    d.card_id ? `card:${d.card_id}` : `nm:${d.id}`,
  DISCARD_UNDO_WINDOW_MS: 10_000,
}));

// The editor -> a plain textarea driving onChange. Mocked here because
// <waggle-text-editor> needs `attachInternals` (absent in happy-dom) and its
// import would re-register the NLDD tags the setup file stubs. onKeyDown is
// wired through so the real MessageEditor's own keydown handling (Ctrl+Enter,
// Ctrl+Shift+Enter, Ctrl+K) can be exercised.
vi.mock('./nldd/NlddMarkdownEditor.vue', () => ({
  default: defineComponent({
    name: 'NlddMarkdownEditor',
    props: ['value', 'onChange', 'onReady', 'onKeyDown', 'placeholder', 'readOnly',
      'accessibleLabel', 'mentions', 'notesMarks', 'rows', 'mentionUnavailableHint'],
    setup(props) {
      return () =>
        h('textarea', {
          'data-testid': 'editor',
          value: props.value,
          'data-mention-hint': props.mentionUnavailableHint ?? '',
          onInput: (e: Event) => props.onChange?.((e.target as HTMLTextAreaElement).value),
          onKeydown: (e: KeyboardEvent) => props.onKeyDown?.(e),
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
              muted: false,
              last_post_at: 0,
            }),
        });
    },
  }),
}));

// SendButton -> two plain buttons so tests can hit onSend/onSchedule directly
// (the real chevron routes through SchedulePopover). openSchedule is exposed
// (a spy) so the Ctrl/Cmd+Shift+Enter wiring in ComposeOverlay can be proven
// without the real SchedulePopover/TimePresetPicker.
const openScheduleSpy = vi.fn();
vi.mock('./SendButton.vue', () => ({
  default: defineComponent({
    name: 'SendButton',
    props: ['onSend', 'onSchedule', 'disabled', 'scheduleDisabledReason', 'isSending', 'options'],
    setup(props, { expose }) {
      expose({ openSchedule: openScheduleSpy });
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
            onClick: () => props.onSchedule?.({ iso: '2030-01-01T10:00:00.000Z', abortOnThreadChange: true }),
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
import { notificationBus } from '../notifications';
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
  cancelledDiscards = [];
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
  it('hints at the "Aan" field while @ has no channel to scope to', async () => {
    const wrapper = mountOverlay();
    await flushPromises();
    const hint = () => wrapper.get('[data-testid="editor"]').attributes('data-mention-hint');

    expect(hint()).toBe('Kies eerst een kanaal bij Aan');

    // A person has no channel either, so the mention fetcher still has nothing.
    wrapper.findComponent({ name: 'TargetPicker' }).vm.$emit('update:modelValue', {
      kind: 'person',
      display_name: 'Noor',
      channel_id: null,
      channel_type: null,
      team_id: null,
      team_display_name: null,
      mm_user_id: 'u-noor',
      username: 'noor',
      avatar_version: 0,
      last_viewed_at: 0,
      muted: false,
      last_post_at: 0,
    });
    await flushPromises();
    expect(hint()).toBe('Kies eerst een kanaal bij Aan');

    await wrapper.get('[data-testid="pick-target"]').trigger('click');
    expect(hint()).toBe('');
  });

  it('can hold a message to a person back, not one to a channel', async () => {
    const wrapper = mountOverlay();
    await flushPromises();
    const canHoldBack = () =>
      wrapper.getComponent({ name: 'SendButton' }).props('options').abortOnThreadChange;

    await wrapper.get('[data-testid="pick-target"]').trigger('click');
    expect(canHoldBack()).toBe(false);

    wrapper.getComponent({ name: 'TargetPicker' }).vm.$emit('update:modelValue', {
      kind: 'person',
      display_name: 'Noor',
      mm_user_id: 'u-noor',
    });
    await flushPromises();
    expect(canHoldBack()).toBe(true);

    await wrapper.get('[data-testid="editor"]').setValue('tot morgen');
    await wrapper.get('[data-testid="schedule"]').trigger('click');
    await flushPromises();
    const call = (api.post as Mock).mock.calls.find((c) => c[0] === '/api/scheduled-posts');
    expect(call![1]).toMatchObject({ dm_user_id: 'u-noor', abort_on_thread_change: true });
  });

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

  // The id comes from the answer: a message to a person has no channel before.
  it('refreshes the channel the message landed in, so an open channel shows it', async () => {
    (api.post as Mock).mockImplementation((url: string, body: Record<string, unknown> = {}) =>
      Promise.resolve(
        url === '/api/messages' ? { post_id: 'p1', channel_id: 'c-landed' } : { id: 'nmd-1', files: [], ...body },
      ),
    );
    const invalidate = vi.spyOn(QueryClient.prototype, 'invalidateQueries');
    const wrapper = mountOverlay();
    await composeMessage(wrapper);
    await wrapper.get('[data-testid="send"]').trigger('click');
    const key = ['unread', 'acc-1', 'channel', 'c-landed'];
    expect(invalidate).not.toHaveBeenCalledWith({ queryKey: key });

    await fireLast();
    await flushPromises();
    expect(invalidate).toHaveBeenCalledWith({ queryKey: key });
    invalidate.mockRestore();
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

  it('a failed send keeps the concept and shows an error notification', async () => {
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
    expect(notificationBus.add).toHaveBeenCalledWith(
      expect.objectContaining({ variant: 'critical', message: expect.stringMatching(/mislukt/i) }),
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

  it('Ctrl/Cmd+Shift+Enter opens the schedule popover, same wiring as ReplyComposer', async () => {
    // SendButton is mocked here (real SchedulePopover/TimePresetPicker is
    // covered elsewhere); this proves MessageEditor's `schedule` emit reaches
    // SendButton's exposed openSchedule(), the same wiring ReplyComposer uses.
    const wrapper = mountOverlay();
    await composeMessage(wrapper);

    await wrapper.get('[data-testid="editor"]').trigger('keydown', {
      key: 'Enter',
      ctrlKey: true,
      shiftKey: true,
    });

    expect(openScheduleSpy).toHaveBeenCalledOnce();
  });

  it('opened for a person, it addresses the message to them on their server', async () => {
    composerStore.openTo({
      accountId: 'acc-1',
      userId: 'u-noor',
      displayName: 'Noor Bakker',
      username: 'noor',
      avatarVersion: 0,
    });
    const wrapper = mountOverlay();
    await flushPromises();

    expect(wrapper.findComponent({ name: 'TargetPicker' }).props('modelValue')).toMatchObject({
      kind: 'person',
      mm_user_id: 'u-noor',
      display_name: 'Noor Bakker',
    });
    await wrapper.get('[data-testid="editor"]').setValue('hoi Noor');
    await wrapper.get('[data-testid="send"]').trigger('click');
    await fireLast();
    await flushPromises();

    const messageCall = (api.post as Mock).mock.calls.find((c) => c[0] === '/api/messages');
    expect(messageCall![1]).toMatchObject({
      account_id: 'acc-1',
      content: 'hoi Noor',
      channel_id: null,
      dm_user_id: 'u-noor',
    });
  });

  it('leaves "Aan" empty when the person\'s server is not linked', async () => {
    composerStore.openTo({
      accountId: 'acc-gone',
      userId: 'u-noor',
      displayName: 'Noor Bakker',
      username: 'noor',
      avatarVersion: 0,
    });
    const wrapper = mountOverlay();
    await flushPromises();

    expect(wrapper.findComponent({ name: 'TargetPicker' }).props('modelValue')).toBeNull();
  });

  it('a plain open after a person forgets them', async () => {
    composerStore.openTo({
      accountId: 'acc-1',
      userId: 'u-noor',
      displayName: 'Noor Bakker',
      username: 'noor',
      avatarVersion: 0,
    });
    composerStore.close();
    composerStore.open();
    const wrapper = mountOverlay();
    await flushPromises();

    expect(wrapper.findComponent({ name: 'TargetPicker' }).props('modelValue')).toBeNull();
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

  describe('pasting', () => {
    // A paste the way a browser delivers it: the clipboard is only reachable
    // through `clipboardData.items`.
    function paste(el: Element, items: { kind: string; getAsFile: () => File | null }[]): Event {
      const event = new Event('paste', { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'clipboardData', { value: { items } });
      el.dispatchEvent(event);
      return event;
    }
    const fileItem = (file: File) => ({ kind: 'file', getAsFile: () => file });

    function stubUpload() {
      // uploadOutgoingFile posts via raw fetch, not the mocked api client.
      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ ref: 'r-1', name: 'x', size: 3, mime: 'image/png' }),
      });
      vi.stubGlobal('fetch', fetchMock);
      return fetchMock;
    }

    afterEach(() => vi.unstubAllGlobals());

    it('adds a pasted screenshot as an attachment, named after the moment it was pasted', async () => {
      const fetchMock = stubUpload();
      const wrapper = mountOverlay();
      await flushPromises();

      // A screenshot arrives from the OS clipboard as a bare image.png.
      const event = paste(wrapper.get('[data-testid="editor"]').element, [
        fileItem(new File(['png'], 'image.png', { type: 'image/png' })),
      ]);
      await flushPromises();

      expect(fetchMock).toHaveBeenCalledWith(
        '/api/outgoing-files',
        expect.objectContaining({ method: 'POST' }),
      );
      expect(wrapper.text()).toMatch(/Screenshot \d{4}-\d{2}-\d{2} \d{2}-\d{2}-\d{2}\.png/);
      // The browser must not paste the file as well.
      expect(event.defaultPrevented).toBe(true);
    });

    it('leaves a paste without files to the editor', async () => {
      const fetchMock = stubUpload();
      const wrapper = mountOverlay();
      await flushPromises();

      const event = paste(wrapper.get('[data-testid="editor"]').element, [
        { kind: 'string', getAsFile: () => null },
      ]);
      await flushPromises();

      expect(fetchMock).not.toHaveBeenCalled();
      expect(event.defaultPrevented).toBe(false);
    });

    it('reports a paste past the cap on the overlay\'s own error line', async () => {
      const fetchMock = stubUpload();
      const wrapper = mountOverlay();
      await flushPromises();

      const eleven = Array.from({ length: 11 }, (_, i) =>
        fileItem(new File(['x'], `bijlage-${i}.txt`, { type: 'text/plain' })),
      );
      paste(wrapper.get('[data-testid="editor"]').element, eleven);
      await flushPromises();

      expect(fetchMock).toHaveBeenCalledTimes(10);
      expect(wrapper.get('[role="alert"]').text()).toBe(
        'Maximaal 10 bijlagen per bericht. Extra bestanden niet toegevoegd.',
      );
    });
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

  it('labels the Server field, which is what names the select since NLDD 0.8.81', async () => {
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
    // The name itself is not observable here: nldd-form-field and nldd-dropdown
    // are stubs in happy-dom, so the hand-off that puts the caption on the
    // select never runs. The label is the half we own.
    const field = wrapper.findAll('nldd-form-field').find((f) => f.find('select').exists());
    expect(field?.attributes('label')).toBe('Server');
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


  it('emptying a saved concept cleans it up silently after the undo window', async () => {
    // No discard button in this composer: emptying the editor is the discard.
    // Without this the row survives as a "Leeg concept" nobody asked for.
    const wrapper = mountOverlay();
    await flushPromises();
    await wrapper.get('[data-testid="editor"]').setValue('iets');
    await new Promise((r) => setTimeout(r, 700));
    await flushPromises();

    await wrapper.get('[data-testid="editor"]').setValue('');
    await flushPromises();

    expect(delayedDiscards.map((d) => d.key)).toEqual(['nm:nmd-1']);
    expect(delayedDiscards[0].silent).toBe(true);
    // Silent: no notification, unlike the button on the Concepten page.
    expect(vi.mocked(notificationBus.add)).not.toHaveBeenCalled();

    await delayedDiscards[0].fire();
    expect(draftDeletes()).toContain('/api/new-message-draft/nmd-1');
  });

  it('typing again takes the cleanup back', async () => {
    const wrapper = mountOverlay();
    await flushPromises();
    await wrapper.get('[data-testid="editor"]').setValue('iets');
    await new Promise((r) => setTimeout(r, 700));
    await flushPromises();

    await wrapper.get('[data-testid="editor"]').setValue('');
    await flushPromises();
    expect(delayedDiscards).toHaveLength(1);

    await wrapper.get('[data-testid="editor"]').setValue('toch niet');
    await flushPromises();
    expect(cancelledDiscards).toContain('nm:nmd-1');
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
