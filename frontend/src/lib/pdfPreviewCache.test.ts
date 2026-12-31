import { afterEach, describe, expect, it, vi } from 'vitest';

import { ApiError, onAuthExpired } from '../api/client';
import { MAX_CACHED_PDF_BYTES, clearPdfPreviewCache, loadPdfPreview } from './pdfPreviewCache';

function pdfResponse(bytes: number, type = 'application/pdf'): Response {
  return new Response(new Blob([new Uint8Array(bytes)], { type }));
}

function target(fileId: string, accountId: string | null = 'acc-1', url = `/pdf/${fileId}`) {
  return { accountId, fileId, url };
}

/** A fetch that stays open until `resolve` is called or its signal aborts. */
function pendingFetch() {
  let signal: AbortSignal | undefined;
  let resolve: (r: Response) => void = () => {};
  const fn = vi.fn(
    (_url: string, init: RequestInit) =>
      new Promise<Response>((res, rej) => {
        signal = init.signal ?? undefined;
        resolve = res;
        signal?.addEventListener('abort', () => rej(new DOMException('Aborted', 'AbortError')));
      }),
  );
  return { fn, resolve: (r: Response) => resolve(r), signal: () => signal };
}

describe('pdfPreviewCache', () => {
  afterEach(() => {
    clearPdfPreviewCache();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('converts once: a second open of the same attachment comes from memory', async () => {
    const fetchMock = vi.fn(() => Promise.resolve(pdfResponse(10)));
    vi.stubGlobal('fetch', fetchMock);

    const first = await loadPdfPreview(target('a'));
    const second = await loadPdfPreview(target('a'));

    expect(second).toBe(first);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('keys by account and file id, not by URL', async () => {
    const fetchMock = vi.fn(() => Promise.resolve(pdfResponse(10)));
    vi.stubGlobal('fetch', fetchMock);

    const first = await loadPdfPreview(target('a', 'acc-1', '/pdf/a/one.pdf'));
    const sameFile = await loadPdfPreview(target('a', 'acc-1', '/pdf/a/other.pdf'));
    const otherAccount = await loadPdfPreview(target('a', 'acc-2'));

    expect(sameFile).toBe(first);
    expect(otherAccount).not.toBe(first);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('treats a missing account like the empty one', async () => {
    const fetchMock = vi.fn(() => Promise.resolve(pdfResponse(10)));
    vi.stubGlobal('fetch', fetchMock);

    const first = await loadPdfPreview(target('a', null));
    expect(await loadPdfPreview(target('a', ''))).toBe(first);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('builds an application/pdf blob whatever the response says', async () => {
    const created: Blob[] = [];
    const createObjectURL = URL.createObjectURL.bind(URL);
    vi.spyOn(URL, 'createObjectURL').mockImplementation((b) => {
      created.push(b as Blob);
      return createObjectURL(b as Blob);
    });
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(pdfResponse(10, 'text/html'))));

    await loadPdfPreview(target('a'));

    expect(created[0].type).toBe('application/pdf');
  });

  it('shares a request already in flight instead of starting a second one', async () => {
    const pending = pendingFetch();
    vi.stubGlobal('fetch', pending.fn);

    const first = loadPdfPreview(target('a'));
    const second = loadPdfPreview(target('a', 'acc-1', '/pdf/a/other.pdf'));
    pending.resolve(pdfResponse(10));

    expect(await second).toBe(await first);
    expect(pending.fn).toHaveBeenCalledOnce();
  });

  it('rejects with an ApiError carrying the problem so the modal can say why', async () => {
    const body = { type: '/problems/document-preview/timeout', status: 504 };
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(
          new Response(JSON.stringify(body), {
            status: 504,
            headers: { 'content-type': 'application/problem+json' },
          }),
        ),
      ),
    );

    const error = await loadPdfPreview(target('slow')).catch((e) => e);

    expect(error).toBeInstanceOf(ApiError);
    expect(error.status).toBe(504);
    expect(error.body).toEqual(body);
  });

  it('does not cache a failure', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(pdfResponse(10));
    vi.stubGlobal('fetch', fetchMock);

    await expect(loadPdfPreview(target('a'))).rejects.toMatchObject({ status: 503 });
    await expect(loadPdfPreview(target('a'))).resolves.toMatch(/^blob:/);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('reports a 401 to the app like every other API call', async () => {
    const expired = vi.fn();
    const off = onAuthExpired(expired);
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response(null, { status: 401 }))));

    await expect(loadPdfPreview(target('a'))).rejects.toMatchObject({ status: 401 });

    expect(expired).toHaveBeenCalledOnce();
    off();
  });

  describe('aborting', () => {
    it('rejects an aborted caller and caches nothing', async () => {
      const pending = pendingFetch();
      vi.stubGlobal('fetch', pending.fn);
      const controller = new AbortController();

      const load = loadPdfPreview(target('a'), controller.signal);
      controller.abort();

      await expect(load).rejects.toMatchObject({ name: 'AbortError' });
      expect(pending.signal()?.aborted).toBe(true);

      vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(pdfResponse(10))));
      await loadPdfPreview(target('a'));
      expect(fetch).toHaveBeenCalledOnce();
    });

    it('rejects at once for a signal that is already aborted', async () => {
      const fetchMock = vi.fn();
      vi.stubGlobal('fetch', fetchMock);
      const controller = new AbortController();
      controller.abort();

      await expect(loadPdfPreview(target('a'), controller.signal)).rejects.toMatchObject({
        name: 'AbortError',
      });
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('keeps a shared request alive for the caller that stays', async () => {
      const pending = pendingFetch();
      vi.stubGlobal('fetch', pending.fn);
      const leaving = new AbortController();

      const left = loadPdfPreview(target('a'), leaving.signal);
      const staying = loadPdfPreview(target('a'));
      leaving.abort();
      await expect(left).rejects.toMatchObject({ name: 'AbortError' });
      expect(pending.signal()?.aborted).toBe(false);

      pending.resolve(pdfResponse(10));
      await expect(staying).resolves.toMatch(/^blob:/);
    });

    it('starts a fresh request for a newcomer after the last caller left', async () => {
      const first = pendingFetch();
      vi.stubGlobal('fetch', first.fn);
      const leaving = new AbortController();
      const left = loadPdfPreview(target('a'), leaving.signal);
      leaving.abort();
      await left.catch(() => {});

      vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(pdfResponse(10))));
      await expect(loadPdfPreview(target('a'))).resolves.toMatch(/^blob:/);
      expect(fetch).toHaveBeenCalledOnce();
    });
  });

  it('drops the least recently opened PDF past the byte ceiling, and revokes it', async () => {
    const half = MAX_CACHED_PDF_BYTES / 2;
    const fetchMock = vi.fn(() => Promise.resolve(pdfResponse(half)));
    vi.stubGlobal('fetch', fetchMock);
    const revoke = vi.spyOn(URL, 'revokeObjectURL');

    const a = await loadPdfPreview(target('a'));
    await loadPdfPreview(target('b'));
    await loadPdfPreview(target('a')); // touch: b is now the oldest
    await loadPdfPreview(target('c')); // over the ceiling

    expect(revoke).toHaveBeenCalledOnce();
    expect(await loadPdfPreview(target('a'))).toBe(a);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    await loadPdfPreview(target('b'));
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('clearing revokes every URL and forgets them', async () => {
    const fetchMock = vi.fn(() => Promise.resolve(pdfResponse(10)));
    vi.stubGlobal('fetch', fetchMock);
    const revoke = vi.spyOn(URL, 'revokeObjectURL');
    await loadPdfPreview(target('a'));
    await loadPdfPreview(target('b'));

    clearPdfPreviewCache();

    expect(revoke).toHaveBeenCalledTimes(2);
    await loadPdfPreview(target('a'));
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('clearing stops a request under way, so a late answer is not cached', async () => {
    const pending = pendingFetch();
    vi.stubGlobal('fetch', pending.fn);

    const load = loadPdfPreview(target('a'));
    clearPdfPreviewCache();

    await expect(load).rejects.toMatchObject({ name: 'AbortError' });
    expect(pending.signal()?.aborted).toBe(true);
  });
});
