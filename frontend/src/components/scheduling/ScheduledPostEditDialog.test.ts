import { VueQueryPlugin } from '@tanstack/vue-query';
import { flushPromises, mount } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h, ref } from 'vue';

const {
  mutateAsync,
  apiDelete,
  apiPost,
  fetchChannelMentionCandidates,
  holdScheduledForEdit,
  releaseScheduledEditHold,
} = vi.hoisted(() => ({
  holdScheduledForEdit: vi.fn(),
  releaseScheduledEditHold: vi.fn(),
  mutateAsync: vi.fn(),
  apiDelete: vi.fn(),
  apiPost: vi.fn(),
  fetchChannelMentionCandidates: vi.fn(),
}));

vi.mock('../../api/outgoingPosts', () => ({
  usePatchScheduled: () => ({ mutateAsync, isPending: ref(false) }),
  uploadOutgoingFile: vi.fn(),
  holdScheduledForEdit,
  releaseScheduledEditHold,
}));
vi.mock('../../api/client', () => ({ api: { delete: apiDelete, post: apiPost } }));
vi.mock('../../api/mmCompose', () => ({
  fetchChannelCandidates: vi.fn(),
  fetchChannelMentionCandidates,
}));
vi.mock('../composer/MessageEditor.vue', () => ({
  default: defineComponent({
    name: 'MessageEditor',
    props: ['value', 'rows', 'disabled', 'mentions', 'channels', 'accessibleLabel', 'onAttach'],
    emits: ['change', 'submit'],
    setup(props, { emit, slots }) {
      return () =>
        h('div', [
          h('textarea', {
            value: props.value,
            onInput: (e: Event) => emit('change', (e.target as HTMLTextAreaElement).value),
          }),
          slots.between?.(),
        ]);
    },
  }),
}));
vi.mock('../Modal.vue', () => ({
  default: defineComponent({
    name: 'Modal',
    props: ['title', 'size'],
    emits: ['close'],
    setup(_, { emit, slots }) {
      return () =>
        h('div', [
          h('button', { 'data-test': 'modal-close', onClick: () => emit('close') }),
          slots.default?.(),
          slots.actions?.(),
        ]);
    },
  }),
}));
// The real picker teleports into the overlay host; one preset is enough here.
const PICKED = '2030-01-02T08:00:00.000Z';
vi.mock('./TimePresetPicker.vue', () => ({
  default: defineComponent({
    name: 'TimePresetPicker',
    emits: ['select', 'close'],
    setup(_, { emit }) {
      return () => h('button', { 'data-test': 'pick-time', onClick: () => emit('select', PICKED) });
    },
  }),
}));

import ScheduledPostEditDialog from './ScheduledPostEditDialog.vue';
import type { ScheduledPost } from '../../types/api';

function makePost(overrides: Partial<ScheduledPost> = {}): ScheduledPost {
  return {
    id: 'post-1',
    card_id: 'card-1',
    account_id: 'acc-1',
    channel_id: null,
    channel_type: null,
    channel_display_name: null,
    team_display_name: null,
    state: 'scheduled',
    content: 'Hallo daar',
    scheduled_at: '2099-05-01T09:00:00.000Z',
    sequence: 0,
    abort_on_thread_change: false,
    mark_card_done_on_send: false,
    cancellation_reason: null,
    cancellation_detail: null,
    files: [{ ref: 'held-1', name: 'a.pdf', size: 10, mime: 'application/pdf' }],
    sent_post_id: null,
    sending_attempts: 0,
    last_error: null,
    last_attempt_at: null,
    created_at: '2026-04-27T00:00:00Z',
    updated_at: '2026-04-27T00:00:00Z',
    ...overrides,
  };
}

function setup(post: ScheduledPost = makePost()) {
  const onClose = vi.fn();
  const wrapper = mount(ScheduledPostEditDialog, {
    props: { post, onClose },
    global: { plugins: [VueQueryPlugin] },
  });
  return { wrapper, onClose };
}

type Wrapper = ReturnType<typeof setup>['wrapper'];

async function typeText(wrapper: Wrapper, text: string) {
  const ta = wrapper.find('textarea');
  (ta.element as HTMLTextAreaElement).value = text;
  await ta.trigger('input');
}
async function removeHeld(wrapper: Wrapper) {
  await wrapper.find('nldd-icon-button[accessible-label="Verwijder a.pdf"]').trigger('click');
}
async function closeDialog(wrapper: Wrapper) {
  await wrapper.get('[data-test="modal-close"]').trigger('click');
  await flushPromises();
}
async function click(wrapper: Wrapper, label: string) {
  await wrapper.find(`nldd-button[text="${label}"]`).trigger('click');
  await flushPromises();
}

describe('ScheduledPostEditDialog', () => {
  beforeEach(() => {
    mutateAsync.mockReset().mockResolvedValue(undefined);
    apiDelete.mockReset().mockResolvedValue(undefined);
    apiPost.mockReset().mockResolvedValue({ users: [], channels: [] });
    fetchChannelMentionCandidates.mockReset().mockResolvedValue([]);
    holdScheduledForEdit.mockReset().mockResolvedValue(undefined);
    releaseScheduledEditHold.mockReset().mockResolvedValue(undefined);
  });

  // A card row stores no channel; without its card the @ would find nobody.
  it('looks up @-mentions through the card for a card row', async () => {
    const { wrapper } = setup();
    const mentions = wrapper.findComponent({ name: 'MessageEditor' }).props('mentions');
    await mentions.fetch('no');
    expect(apiPost).toHaveBeenCalledWith(
      '/api/mm/cards/card-1/mention-candidates',
      { q: 'no', kind: undefined },
      { skipAuthRedirect: true },
    );
    expect(fetchChannelMentionCandidates).not.toHaveBeenCalled();
  });

  it('looks up @-mentions in its own channel for a card-less row', async () => {
    const { wrapper } = setup(makePost({ card_id: null, channel_id: 'chan-1' }));
    const mentions = wrapper.findComponent({ name: 'MessageEditor' }).props('mentions');
    await mentions.fetch('no');
    expect(fetchChannelMentionCandidates).toHaveBeenCalledWith('acc-1', 'chan-1', 'no');
    expect(apiPost).not.toHaveBeenCalled();
  });

  it('saves the edited text and the held attachment ref', async () => {
    const { wrapper, onClose } = setup();
    await typeText(wrapper, 'Aangepast');
    await click(wrapper, 'Opslaan');
    expect(mutateAsync).toHaveBeenCalledWith({
      id: 'post-1',
      content: 'Aangepast',
      fileRefs: ['held-1'],
    });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('lets go of the conversation check when its box is unticked', async () => {
    const { wrapper } = setup(makePost({ abort_on_thread_change: true }));
    const box = wrapper.get('nldd-checkbox-field');
    expect(box.attributes('checked')).toBeDefined();
    box.element.dispatchEvent(new CustomEvent('change', { detail: { checked: false } }));
    await click(wrapper, 'Opslaan');
    expect(mutateAsync.mock.calls[0][0]).toMatchObject({ abortOnThreadChange: false });
  });

  it('offers no box on a message scheduled without the check', () => {
    expect(setup().wrapper.find('nldd-checkbox-field').exists()).toBe(false);
  });

  it('removing a held attachment then saving sends no refs and deletes nothing', async () => {
    const { wrapper } = setup();
    await removeHeld(wrapper);
    await click(wrapper, 'Opslaan');
    expect(mutateAsync).toHaveBeenCalledWith({ id: 'post-1', content: 'Hallo daar', fileRefs: [] });
    expect(apiDelete).not.toHaveBeenCalled();
  });

  it('removing a held attachment then closing leaves the row untouched', async () => {
    const { wrapper, onClose } = setup();
    await removeHeld(wrapper);
    await closeDialog(wrapper);
    expect(apiDelete).not.toHaveBeenCalled();
    expect(mutateAsync).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('shows a rejected save in an alert and stays open', async () => {
    const message = 'Te laat: dit bericht is al verzonden of wordt nu verzonden.';
    mutateAsync.mockRejectedValue(new Error(message));
    const { wrapper, onClose } = setup();
    await click(wrapper, 'Opslaan');
    expect(wrapper.find('[role="alert"]').text()).toBe(message);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('does not save when the text is empty and no attachment is left', async () => {
    const { wrapper, onClose } = setup();
    await removeHeld(wrapper);
    await typeText(wrapper, '');
    await click(wrapper, 'Opslaan');
    expect(mutateAsync).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('holds the post on open', () => {
    setup();
    expect(holdScheduledForEdit).toHaveBeenCalledWith('post-1');
  });

  it('renews the hold every 60 seconds', async () => {
    vi.useFakeTimers();
    try {
      const { wrapper } = setup();
      expect(holdScheduledForEdit).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(60_000);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(holdScheduledForEdit).toHaveBeenCalledTimes(3);
      wrapper.unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it('releases the hold once after a successful save, even after unmount', async () => {
    const { wrapper } = setup();
    await click(wrapper, 'Opslaan');
    wrapper.unmount();
    expect(releaseScheduledEditHold).toHaveBeenCalledOnce();
    expect(releaseScheduledEditHold).toHaveBeenCalledWith('post-1');
  });

  it('releases the hold on closing', async () => {
    const { wrapper } = setup();
    await closeDialog(wrapper);
    expect(releaseScheduledEditHold).toHaveBeenCalledWith('post-1');
  });

  it('shows a rejected hold in an alert and refuses to save', async () => {
    const message = 'Te laat: dit bericht is al verzonden of wordt nu verzonden.';
    holdScheduledForEdit.mockRejectedValue(new Error(message));
    const { wrapper, onClose } = setup();
    await flushPromises();
    expect(wrapper.find('[role="alert"]').text()).toBe(message);
    await click(wrapper, 'Opslaan');
    expect(mutateAsync).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  describe('send time', () => {
    const at = (offsetMs: number) => new Date(Date.now() + offsetMs).toISOString();

    it('warns when the send time has passed and drops the send-time sentence', () => {
      const { wrapper } = setup(makePost({ scheduled_at: at(-60_000) }));
      const warning = wrapper.get('[data-test="overdue-warning"]');
      expect(warning.attributes('variant')).toBe('warning');
      expect(warning.attributes('text')).toMatch(
        /^Dit bericht had om .+ verstuurd moeten worden\. Kies welke versie nu weggaat\. Sluit je dit venster, dan gaat de oorspronkelijke versie\.$/,
      );
      expect(wrapper.text()).not.toContain('Wordt verzonden op');
    });

    it('names both ways out once the time has passed', async () => {
      const { wrapper, onClose } = setup(makePost({ scheduled_at: at(-60_000) }));
      expect(wrapper.find('nldd-button[text="Opslaan"]').exists()).toBe(false);
      expect(wrapper.find('nldd-button[text="Opslaan en versturen"]').exists()).toBe(true);

      await click(wrapper, 'Oorspronkelijke versie versturen');
      expect(mutateAsync).not.toHaveBeenCalled();
      expect(releaseScheduledEditHold).toHaveBeenCalledWith('post-1');
      expect(onClose).toHaveBeenCalledOnce();
    });

    it('"Opslaan en versturen" saves the new version', async () => {
      const { wrapper } = setup(makePost({ scheduled_at: at(-60_000) }));
      await click(wrapper, 'Opslaan en versturen');
      expect(mutateAsync).toHaveBeenCalledWith(expect.objectContaining({ id: 'post-1' }));
    });

    it('offers "Opslaan" and "Annuleren" while the time is ahead', async () => {
      const { wrapper, onClose } = setup(makePost({ scheduled_at: at(3_600_000) }));
      expect(wrapper.find('nldd-button[text="Opslaan"]').exists()).toBe(true);
      expect(wrapper.find('nldd-button[text="Oorspronkelijke versie versturen"]').exists()).toBe(false);

      await click(wrapper, 'Annuleren');
      expect(mutateAsync).not.toHaveBeenCalled();
      expect(releaseScheduledEditHold).toHaveBeenCalledWith('post-1');
      expect(onClose).toHaveBeenCalledOnce();
    });

    it('states the send time while it is ahead', () => {
      const { wrapper } = setup(makePost({ scheduled_at: at(3_600_000) }));
      expect(wrapper.find('[data-test="overdue-warning"]').exists()).toBe(false);
      expect(wrapper.text()).toContain('Wordt verzonden op');
    });

    it('saves a picked time with the text, and says so before saving', async () => {
      const { wrapper } = setup(makePost({ scheduled_at: at(3_600_000) }));
      await wrapper.get('nldd-button[text="Tijdstip wijzigen"]').trigger('click');
      await wrapper.get('[data-test="pick-time"]').trigger('click');
      expect(wrapper.text()).toContain('Wordt na opslaan verzonden op');

      await click(wrapper, 'Opslaan');
      expect(mutateAsync).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'post-1', scheduledAt: PICKED }),
      );
    });

    it('leaves the time alone when it was not changed', async () => {
      const { wrapper } = setup(makePost({ scheduled_at: at(3_600_000) }));
      await click(wrapper, 'Opslaan');
      expect(mutateAsync.mock.calls[0][0].scheduledAt).toBeUndefined();
    });

    it('a new time clears the overdue warning', async () => {
      const { wrapper } = setup(makePost({ scheduled_at: at(-60_000) }));
      expect(wrapper.find('[data-test="overdue-warning"]').exists()).toBe(true);
      await wrapper.get('nldd-button[text="Tijdstip wijzigen"]').trigger('click');
      await wrapper.get('[data-test="pick-time"]').trigger('click');
      expect(wrapper.find('[data-test="overdue-warning"]').exists()).toBe(false);
    });
  });
});
