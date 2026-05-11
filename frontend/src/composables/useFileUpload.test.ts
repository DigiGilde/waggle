import { mount, flushPromises } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent } from 'vue';

import { useFileUpload } from './useFileUpload';

// Helper: mount a component that calls the composable and exposes its result
function mountHook(cardId: string) {
  let result: ReturnType<typeof useFileUpload> | undefined;
  const Comp = defineComponent({
    setup() {
      result = useFileUpload(cardId);
      return result;
    },
    template: '<div />',
  });
  const wrapper = mount(Comp);
  return { wrapper, getResult: () => result! };
}

function makeFile(name: string, content = 'x'): File {
  return new File([content], name, { type: 'image/png' });
}

describe('useFileUpload', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('starts empty', () => {
    const { getResult } = mountHook('card-1');
    expect(getResult().files.value).toEqual([]);
  });

  it('transitions pending -> uploading -> done', async () => {
    (fetch as ReturnType<typeof vi.fn>).mockResolvedValue({
      ok: true,
      status: 201,
      json: async () => ({
        file_id: 'f-1',
        name: 'photo.png',
        size: 1,
        mime: 'image/png',
      }),
    });
    const { getResult } = mountHook('card-1');
    getResult().addFile(makeFile('photo.png'));
    expect(getResult().files.value).toHaveLength(1);
    expect(getResult().files.value[0].status).toMatch(/pending|uploading/);

    await flushPromises();
    expect(getResult().files.value[0].status).toBe('done');
    expect(getResult().files.value[0].fileId).toBe('f-1');
  });

  it('transitions to error on failure', async () => {
    (fetch as ReturnType<typeof vi.fn>).mockResolvedValue({
      ok: false,
      status: 413,
      json: async () => ({ detail: 'too big' }),
    });
    const { getResult } = mountHook('card-1');
    getResult().addFile(makeFile('big.zip'));
    await flushPromises();
    expect(getResult().files.value[0].status).toBe('error');
    expect(getResult().files.value[0].error).toContain('too big');
  });

  it('removeFile drops the file from state', async () => {
    (fetch as ReturnType<typeof vi.fn>).mockResolvedValue({
      ok: true,
      status: 201,
      json: async () => ({ file_id: 'f-1', name: 'a', size: 1, mime: 'text/plain' }),
    });
    const { getResult } = mountHook('card-1');
    getResult().addFile(makeFile('a.txt'));
    await flushPromises();
    expect(getResult().files.value[0].status).toBe('done');
    const localId = getResult().files.value[0].localId;
    getResult().removeFile(localId);
    expect(getResult().files.value).toEqual([]);
  });
});
