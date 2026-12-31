import { mount, flushPromises } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent } from 'vue';

import { useFileUpload } from './useFileUpload';

function mountHook() {
  let result: ReturnType<typeof useFileUpload> | undefined;
  const Comp = defineComponent({
    setup() {
      result = useFileUpload();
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
    const { getResult } = mountHook();
    expect(getResult().files.value).toEqual([]);
  });

  it('transitions pending -> uploading -> done, keeping the ref', async () => {
    (fetch as ReturnType<typeof vi.fn>).mockResolvedValue({
      ok: true,
      status: 201,
      json: async () => ({ ref: 'r-1', name: 'photo.png', size: 1, mime: 'image/png' }),
    });
    const { getResult } = mountHook();
    getResult().addFile(makeFile('photo.png'));
    expect(getResult().files.value).toHaveLength(1);
    expect(getResult().files.value[0].status).toMatch(/pending|uploading/);

    await flushPromises();
    expect(getResult().files.value[0].status).toBe('done');
    expect(getResult().files.value[0].ref).toBe('r-1');
  });

  it('clear() drops all chips without deleting the parked refs', async () => {
    (fetch as ReturnType<typeof vi.fn>).mockResolvedValue({
      ok: true,
      status: 201,
      json: async () => ({ ref: 'r-1', name: 'photo.png', size: 1, mime: 'image/png' }),
    });
    const { getResult } = mountHook();
    getResult().addFile(makeFile('photo.png'));
    await flushPromises();
    expect(getResult().files.value).toHaveLength(1);

    (fetch as ReturnType<typeof vi.fn>).mockClear();
    getResult().clear();

    expect(getResult().files.value).toEqual([]);
    // The ref is now owned by the scheduled/sent row, so clear() must NOT delete it.
    expect(fetch).not.toHaveBeenCalled();
  });

  it('transitions to error on failure', async () => {
    (fetch as ReturnType<typeof vi.fn>).mockResolvedValue({
      ok: false,
      status: 413,
      json: async () => ({ detail: 'Dit bestand is groter dan 55 MB.' }),
    });
    const { getResult } = mountHook();
    getResult().addFile(makeFile('big.zip'));
    await flushPromises();
    expect(getResult().files.value[0].status).toBe('error');
    expect(getResult().files.value[0].error).toContain('groter dan');
  });

  it('names the problem when a 413 carries no detail', async () => {
    (fetch as ReturnType<typeof vi.fn>).mockResolvedValue(
      new Response('Content Too Large', { status: 413 }),
    );
    const { getResult } = mountHook();
    getResult().addFile(makeFile('big.zip'));
    await flushPromises();
    expect(getResult().files.value[0].error).toBe('Dit bestand is te groot.');
  });

  it('seedDone shows already-parked files as done, skipping refs it already has', () => {
    const { getResult } = mountHook();
    getResult().seedDone([
      { ref: 'r-1', name: 'a.txt', mime: 'text/plain', size: 3 },
      { ref: 'r-2', name: 'b.txt', mime: 'text/plain', size: 4 },
    ]);
    expect(getResult().files.value.map((f) => f.ref)).toEqual(['r-1', 'r-2']);
    expect(getResult().files.value.every((f) => f.status === 'done')).toBe(true);
    // Re-seeding r-1 is a no-op; r-3 is appended.
    getResult().seedDone([
      { ref: 'r-1', name: 'a.txt', mime: 'text/plain', size: 3 },
      { ref: 'r-3', name: 'c.txt', mime: 'text/plain', size: 5 },
    ]);
    expect(getResult().files.value.map((f) => f.ref)).toEqual(['r-1', 'r-2', 'r-3']);
  });

  it('frees the bytes when a file is removed mid-upload', async () => {
    const fetchMock = fetch as ReturnType<typeof vi.fn>;
    let resolveUpload: (() => void) | undefined;
    fetchMock.mockImplementation((_url: string, opts?: { method?: string }) => {
      if (opts?.method === 'DELETE') {
        return Promise.resolve({ ok: true, status: 204, json: async () => ({}) });
      }
      return new Promise((res) => {
        resolveUpload = () =>
          res({
            ok: true,
            status: 201,
            json: async () => ({ ref: 'r-9', name: 'big.zip', size: 1, mime: 'application/zip' }),
          });
      });
    });

    const { getResult } = mountHook();
    getResult().addFile(makeFile('big.zip'));
    await flushPromises(); // let the upload start (fetch called, resolver captured)
    const localId = getResult().files.value[0].localId;

    getResult().removeFile(localId); // no ref yet - nothing to DELETE at this point
    expect(getResult().files.value).toEqual([]);

    resolveUpload!(); // the parked upload lands after removal
    await flushPromises();

    // The completed-but-orphaned upload's ref is deleted instead of lingering.
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/api/outgoing-files/r-9'),
      expect.objectContaining({ method: 'DELETE' }),
    );
    expect(getResult().files.value).toEqual([]);
  });

  it('surfaces a 2xx response without a ref as an upload error', async () => {
    (fetch as ReturnType<typeof vi.fn>).mockResolvedValue({
      ok: true,
      status: 201,
      json: async () => ({ name: 'a.txt', size: 1, mime: 'text/plain' }), // no ref
    });
    const { getResult } = mountHook();
    getResult().addFile(makeFile('a.txt'));
    await flushPromises();
    expect(getResult().files.value[0].status).toBe('error');
  });

  it('removeFile drops the file and deletes its parked ref', async () => {
    (fetch as ReturnType<typeof vi.fn>).mockResolvedValue({
      ok: true,
      status: 201,
      json: async () => ({ ref: 'r-1', name: 'a', size: 1, mime: 'text/plain' }),
    });
    const { getResult } = mountHook();
    getResult().addFile(makeFile('a.txt'));
    await flushPromises();
    expect(getResult().files.value[0].ref).toBe('r-1');
    const localId = getResult().files.value[0].localId;

    const fetchMock = fetch as ReturnType<typeof vi.fn>;
    fetchMock.mockClear();
    getResult().removeFile(localId);
    expect(getResult().files.value).toEqual([]);
    // The parked bytes are freed so an abandoned upload does not linger.
    await flushPromises();
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/api/outgoing-files/r-1'),
      expect.objectContaining({ method: 'DELETE' }),
    );
  });
});
