import { mount } from '@vue/test-utils';
import type { VueWrapper } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';

import QueuedRow from './QueuedRow.vue';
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
    scheduled_at: '2026-05-01T09:00:00.000Z',
    sequence: 0,
    abort_on_thread_change: false,
    mark_card_done_on_send: false,
    cancellation_reason: null,
    cancellation_detail: null,
    files: [],
    sent_post_id: null,
    sending_attempts: 0,
    last_error: null,
    last_attempt_at: null,
    created_at: '2026-04-27T00:00:00Z',
    updated_at: '2026-04-27T00:00:00Z',
    ...overrides,
  };
}

// The three icon-only actions are nldd-icon-buttons: they carry their name on
// accessible-label, and a `button[aria-label=...]` selector would match nothing
// and quietly assert nothing.
function iconBtn(label: string): string {
  return `nldd-icon-button[accessible-label^="${label}"]`;
}

// Retry and restore are plain buttons with a visible label. Their hint lives on a
// wrapping nldd-tooltip, so matching the label keeps these assertions about the
// action rather than about the hint copy.
function labelledBtn(wrapper: VueWrapper, label: string) {
  return wrapper.findAll('button').find((b) => b.text().trim() === label);
}

describe('QueuedRow state tag (stateTag prop)', () => {
  it('shows a state tag with the state label when stateTag is true', () => {
    const wrapper = mount(QueuedRow, {
      props: { post: makePost({ state: 'failed' }), card: null, stateTag: true },
    });
    const tag = wrapper.find('nldd-tag');
    expect(tag.exists()).toBe(true);
    expect(tag.attributes('text')).toBe('Mislukt');
    expect(tag.attributes('color')).toBe('critical');
  });

  it('reflects the state for a different post state (sent)', () => {
    const wrapper = mount(QueuedRow, {
      props: { post: makePost({ state: 'sent' }), card: null, stateTag: true },
    });
    const tag = wrapper.find('nldd-tag');
    expect(tag.exists()).toBe(true);
    expect(tag.attributes('text')).toBe('Verzonden');
    expect(tag.attributes('color')).toBe('success');
  });

  it('labels a draft row rather than rendering an empty tag', () => {
    // Drafts and scheduled posts share one table and one id space, so 'draft'
    // is part of the state union and the label map has to cover it.
    const wrapper = mount(QueuedRow, {
      props: { post: makePost({ state: 'draft' }), card: null, stateTag: true },
    });
    const tag = wrapper.find('nldd-tag');
    expect(tag.exists()).toBe(true);
    expect(tag.attributes('text')).toBe('Concept');
    expect(tag.attributes('color')).toBe('neutral');
  });

  it('shows no state tag when stateTag is false', () => {
    const wrapper = mount(QueuedRow, {
      props: { post: makePost({ state: 'failed' }), card: null, stateTag: false },
    });
    expect(wrapper.find('nldd-tag').exists()).toBe(false);
  });

  it('shows no state tag by default (prop omitted), as used in the sectioned views', () => {
    const wrapper = mount(QueuedRow, {
      props: { post: makePost({ state: 'failed' }), card: null },
    });
    expect(wrapper.find('nldd-tag').exists()).toBe(false);
  });
});

describe('QueuedRow retry button (Opnieuw)', () => {
  it('is absent for a sent post - it was already delivered, there is nothing to retry', () => {
    const wrapper = mount(QueuedRow, {
      props: { post: makePost({ state: 'sent' }), card: null },
    });
    expect(labelledBtn(wrapper, 'Opnieuw')).toBeUndefined();
  });

  it('is present for a failed post', () => {
    const wrapper = mount(QueuedRow, {
      props: { post: makePost({ state: 'failed' }), card: null },
    });
    expect(labelledBtn(wrapper, 'Opnieuw')).toBeDefined();
  });
});

/** A new-message new message: no card, the target lives denormalised on the row. */
function makeNewMessagePost(overrides: Partial<ScheduledPost> = {}): ScheduledPost {
  return makePost({
    card_id: null,
    channel_id: 'ch-1',
    channel_type: 'O',
    channel_display_name: 'Town Square',
    team_display_name: 'Dev',
    ...overrides,
  });
}

const RESTORE_LABEL = 'Zet terug naar concept';

describe('QueuedRow new-message rows', () => {
  it('shows the stored target instead of card context and has no card to open', () => {
    const wrapper = mount(QueuedRow, {
      props: { post: makeNewMessagePost(), card: null },
    });
    expect(wrapper.text()).toContain('# Town Square · Dev');
    // The card-opening button is the row body itself; a new-message row renders a
    // plain span there instead, so there is nothing to open.
    expect(wrapper.find('[class*="openBtn"]').exists()).toBe(false);
  });

  it('a card row does render that card-opening button', () => {
    const wrapper = mount(QueuedRow, {
      props: { post: makePost(), card: null },
    });
    expect(wrapper.find('[class*="openBtn"]').exists()).toBe(true);
  });

  it('labels a DM target with the stored display name', () => {
    const wrapper = mount(QueuedRow, {
      props: {
        post: makeNewMessagePost({
          channel_type: 'D',
          channel_display_name: 'Noor',
          team_display_name: null,
        }),
        card: null,
      },
    });
    expect(wrapper.text()).toContain('Noor');
  });

  it('pending: hides edit (no card to carry a draft) but keeps send-now and cancel', () => {
    const wrapper = mount(QueuedRow, {
      props: { post: makeNewMessagePost(), card: null },
    });
    expect(wrapper.find(iconBtn('Bewerken')).exists()).toBe(false);
    expect(wrapper.find(iconBtn('Verzend nu')).exists()).toBe(true);
    expect(wrapper.find(iconBtn('Annuleren')).exists()).toBe(true);
  });

  it('icon-only pending buttons carry an accessible name', () => {
    const wrapper = mount(QueuedRow, {
      props: { post: makePost(), card: null },
    });
    expect(wrapper.find(iconBtn('Bewerken')).exists()).toBe(true);
    expect(wrapper.find(iconBtn('Verzend nu')).exists()).toBe(true);
    expect(wrapper.find(iconBtn('Annuleren')).exists()).toBe(true);
  });

  it('failed: offers "Zet terug naar concept" instead of the card retry', () => {
    const wrapper = mount(QueuedRow, {
      props: { post: makeNewMessagePost({ state: 'failed' }), card: null },
    });
    expect(labelledBtn(wrapper, 'Opnieuw')).toBeUndefined();
    expect(labelledBtn(wrapper, RESTORE_LABEL)).toBeDefined();
  });

  it('cancelled: also offers the restore action', () => {
    const wrapper = mount(QueuedRow, {
      props: { post: makeNewMessagePost({ state: 'cancelled' }), card: null },
    });
    expect(labelledBtn(wrapper, RESTORE_LABEL)).toBeDefined();
  });

  it('sent: offers no restore action', () => {
    const wrapper = mount(QueuedRow, {
      props: { post: makeNewMessagePost({ state: 'sent' }), card: null },
    });
    expect(labelledBtn(wrapper, RESTORE_LABEL)).toBeUndefined();
  });

  it('clicking the restore button emits restore', async () => {
    const wrapper = mount(QueuedRow, {
      props: { post: makeNewMessagePost({ state: 'failed' }), card: null },
    });
    await labelledBtn(wrapper, RESTORE_LABEL)!.trigger('click');
    expect(wrapper.emitted('restore')).toHaveLength(1);
  });

  it('disables the restore button while the restore is pending', () => {
    const wrapper = mount(QueuedRow, {
      props: { post: makeNewMessagePost({ state: 'failed' }), card: null, restoreState: 'pending' },
    });
    expect(labelledBtn(wrapper, RESTORE_LABEL)!.attributes('disabled')).toBeDefined();
  });

  it('swaps the button for a confirmation once restored, so a second click cannot duplicate', () => {
    const wrapper = mount(QueuedRow, {
      props: { post: makeNewMessagePost({ state: 'failed' }), card: null, restoreState: 'restored' },
    });
    expect(labelledBtn(wrapper, RESTORE_LABEL)).toBeUndefined();
    expect(wrapper.text()).toContain('Als concept teruggezet');
  });

  it('a failed CARD row keeps the card retry and never shows the restore action', () => {
    const wrapper = mount(QueuedRow, {
      props: { post: makePost({ state: 'failed' }), card: null },
    });
    expect(labelledBtn(wrapper, 'Opnieuw')).toBeDefined();
    expect(labelledBtn(wrapper, RESTORE_LABEL)).toBeUndefined();
  });
});
