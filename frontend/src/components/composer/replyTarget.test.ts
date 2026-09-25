// What the Postvak target actually sends when the schedule panel's
// "Annuleer als de thread verandert" is ticked. The panel only draws that box
// when the target says it can honour it, so both halves are asserted here:
// the option is on, and the flag survives the trip to the request body.
import { VueQueryPlugin } from '@tanstack/vue-query';
import { mount, flushPromises } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h } from 'vue';

import { postReplyTarget, type ReplyScheduleArgs } from './replyTarget';
import { api } from '../../api/client';

vi.mock('../../api/client', () => ({ api: { post: vi.fn(), put: vi.fn(), del: vi.fn() } }));
vi.mock('../../lib/cleanupNotification', () => ({ scheduleCleanupNotification: vi.fn() }));

const post = vi.mocked(api.post);

const ARGS: ReplyScheduleArgs = {
  message: 'straks',
  fileRefs: [],
  idempotencyKey: 'idem-key-test',
  destination: 'thread',
  scheduledAt: '2026-08-20T09:00:00Z',
  abortOnThreadChange: true,
  markDoneOnSend: false,
};

function target() {
  return postReplyTarget({
    accountId: 'acc-1',
    channelId: 'chan-1',
    postId: 'post-1',
    authorName: 'Noor',
    channelTarget: { kind: 'channel', name: 'algemeen' },
  });
}

async function schedule(args: ReplyScheduleArgs): Promise<void> {
  const Harness = defineComponent({
    setup() {
      const sender = target().useSender();
      return () => h('button', { onClick: () => void sender.schedule(args) });
    },
  });
  const wrapper = mount(Harness, { global: { plugins: [VueQueryPlugin] } });
  await wrapper.find('button').trigger('click');
  await flushPromises();
}

function bodyOf(url: string): Record<string, unknown> {
  const call = post.mock.calls.find((c) => c[0] === url);
  expect(call, `no POST to ${url}`).toBeDefined();
  return call![1] as Record<string, unknown>;
}

describe('postReplyTarget', () => {
  beforeEach(() => {
    post.mockReset();
    post.mockResolvedValue({});
  });

  it('offers the abort option: the thread it answers is the baseline', () => {
    expect(target().options.abortOnThreadChange).toBe(true);
  });

  it('carries the abort flag into the scheduled reply', async () => {
    await schedule(ARGS);

    expect(bodyOf('/api/mm/reply/scheduled').abort_on_thread_change).toBe(true);
  });

  it('leaves it off when the box is not ticked', async () => {
    await schedule({ ...ARGS, abortOnThreadChange: false });

    expect(bodyOf('/api/mm/reply/scheduled').abort_on_thread_change).toBe(false);
  });

  it('sends a channel-destined post down the new-message route instead', async () => {
    await schedule({ ...ARGS, destination: 'channel' });

    expect(post.mock.calls.map((c) => c[0])).toEqual(['/api/scheduled-posts']);
    expect(bodyOf('/api/scheduled-posts')).toMatchObject({
      account_id: 'acc-1',
      channel_id: 'chan-1',
      content: 'straks',
      scheduled_at: ARGS.scheduledAt,
      idempotency_key: ARGS.idempotencyKey,
    });
    // Nothing thread-shaped travels along: the post answers no message.
    expect(bodyOf('/api/scheduled-posts')).not.toHaveProperty('abort_on_thread_change');
  });
});
