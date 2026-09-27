import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ref } from 'vue';

const settingsData = ref<{ last_seen_release: string | null } | undefined>(undefined);
const putMutate = vi.fn();

vi.mock('../api/hooks', () => ({
  useSettings: () => ({ data: settingsData }),
  usePutSettings: () => ({ mutate: putMutate }),
}));

vi.mock('../lib/releaseNotes', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/releaseNotes')>()),
  loadReleaseNotes: () => [
    { version: '2026.9.27.1', body: '- middag' },
    { version: '2026.9.27', body: '- ochtend' },
    { version: '2026.8.11', body: '- tweede' },
    { version: '2026.8.7', body: '- eerste' },
  ],
}));

import NieuwInWaggle from './NieuwInWaggle.vue';

enableAutoUnmount(afterEach);

function mountPage() {
  return mount(NieuwInWaggle, {
    global: { stubs: { PageShell: { template: '<div><slot /></div>' }, TopNav: true } },
  });
}

describe('NieuwInWaggle', () => {
  beforeEach(() => {
    putMutate.mockClear();
    settingsData.value = undefined;
  });

  it('lists every release, newest first, one heading per day', () => {
    const wrapper = mountPage();
    // Text order, not h2s: in happy-dom DOMPurify drops the tag of the first
    // element. The heading levels are tested on releaseDaysMarkdown.
    const text = wrapper.get('[data-test="release-notes-page"]').text();
    const order = ['27 september 2026', 'middag', 'ochtend', '11 augustus 2026', '7 augustus 2026'];
    const at = order.map((s) => text.indexOf(s));
    expect(at.every((i) => i >= 0)).toBe(true);
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(text.split('27 september 2026')).toHaveLength(2);
  });

  it('marks everything as seen, so the banner goes', async () => {
    settingsData.value = { last_seen_release: '2026.8.7' };
    mountPage();
    await flushPromises();
    expect(putMutate).toHaveBeenCalledOnce();
    expect(putMutate).toHaveBeenCalledWith({ last_seen_release: '2026.9.27.1' });
  });

  it('writes nothing when the newest release is already seen', async () => {
    settingsData.value = { last_seen_release: '2026.9.27.1' };
    mountPage();
    await flushPromises();
    expect(putMutate).not.toHaveBeenCalled();
  });
});
