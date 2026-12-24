import { flushPromises, mount } from '@vue/test-utils';
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent } from 'vue';

const { put, del } = vi.hoisted(() => ({ put: vi.fn(), del: vi.fn() }));
vi.mock('./client', async (original) => ({
  ...(await original<typeof import('./client')>()),
  api: { put, delete: del },
}));

import { api, ApiError } from './client';
import { useCurrentStatuses, useDeleteStatus, usePlannedStatuses, useUpdateStatus } from './statuses';

function run<T>(composable: () => T): T {
  let out!: T;
  mount(defineComponent({ setup: () => ((out = composable()), () => null) }), {
    global: { plugins: [[VueQueryPlugin, { queryClient: new QueryClient() }]] },
  });
  return out;
}

const gone = new ApiError(404, null, 'planned status not found');
const body = { emoji: 'house', text: '', starts_at: null, ends_at: null };

describe('a status that is gone', () => {
  beforeEach(() => vi.clearAllMocks());

  it('is named in Dutch when changing it', async () => {
    put.mockRejectedValue(gone);
    await expect(run(useUpdateStatus).mutateAsync({ id: 'p1', body })).rejects.toThrow('bestaat niet meer');
  });

  it('is not waited for on a server that gives no answer', async () => {
    del.mockResolvedValue(undefined);
    const get = vi.fn((url: string) =>
      url.includes('custom') ? new Promise(() => {}) : Promise.resolve({ items: [] }),
    );
    Object.assign(api, { get });
    const { remove } = run(() => {
      useCurrentStatuses();
      usePlannedStatuses();
      return { remove: useDeleteStatus() };
    });
    await expect(remove.mutateAsync('p1')).resolves.toBeUndefined();
  });

  it('counts as removed', async () => {
    del.mockRejectedValue(gone);
    await expect(run(useDeleteStatus).mutateAsync('p1')).resolves.toBeUndefined();
    await flushPromises();
  });

  it('passes other refusals on', async () => {
    del.mockRejectedValue(new ApiError(409, null, 'Net aangezet.'));
    await expect(run(useDeleteStatus).mutateAsync('p1')).rejects.toThrow('Net aangezet.');
  });
});
