import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';

import QueuedRow from './QueuedRow.vue';
import type { ScheduledPost } from '../../types/api';

function makePost(overrides: Partial<ScheduledPost> = {}): ScheduledPost {
  return {
    id: 'post-1',
    card_id: 'card-1',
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
    expect(wrapper.find('button[title^="Opnieuw proberen"]').exists()).toBe(false);
  });

  it('is present for a failed post', () => {
    const wrapper = mount(QueuedRow, {
      props: { post: makePost({ state: 'failed' }), card: null },
    });
    expect(wrapper.find('button[title^="Opnieuw proberen"]').exists()).toBe(true);
  });
});
