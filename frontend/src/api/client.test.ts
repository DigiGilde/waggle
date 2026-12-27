import { afterEach, describe, expect, it, vi } from 'vitest';

import { ApiError, onAuthExpired, requestBlob } from './client';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('requestBlob', () => {
  it('returns the body as a blob and sends the session cookie', async () => {
    const fetchMock = vi.fn(() => Promise.resolve(new Response(new Blob(['%PDF-1.7']))));
    vi.stubGlobal('fetch', fetchMock);
    const signal = new AbortController().signal;

    const blob = await requestBlob('/x', { signal });

    expect(await blob.text()).toBe('%PDF-1.7');
    expect(fetchMock).toHaveBeenCalledWith('/x', { method: 'GET', credentials: 'include', signal });
  });

  it('throws an ApiError with the parsed problem document', async () => {
    const problem = { type: '/problems/document-preview/busy', detail: 'Bezet.', status: 503 };
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(
          new Response(JSON.stringify(problem), {
            status: 503,
            headers: { 'content-type': 'application/problem+json' },
          }),
        ),
      ),
    );

    const error = await requestBlob('/x').catch((e) => e);

    expect(error).toBeInstanceOf(ApiError);
    expect(error.status).toBe(503);
    expect(error.body).toEqual(problem);
    expect(error.message).toBe('Bezet.');
  });

  it('leaves the body null when the error is not JSON', async () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response('<html>', { status: 502 }))));

    const error = await requestBlob('/x').catch((e) => e);

    expect(error.body).toBeNull();
    expect(error.message).toBe('HTTP 502');
  });

  it('leaves the body null when the JSON is broken', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(
          new Response('{', { status: 500, headers: { 'content-type': 'application/json' } }),
        ),
      ),
    );

    const error = await requestBlob('/x').catch((e) => e);

    expect(error.body).toBeNull();
  });

  it('tells the app the session is gone on a 401', async () => {
    const expired = vi.fn();
    const off = onAuthExpired(expired);
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response(null, { status: 401 }))));

    await expect(requestBlob('/x')).rejects.toMatchObject({ status: 401 });

    expect(expired).toHaveBeenCalledOnce();
    off();
  });

  it('stays quiet on a 401 when the caller asks', async () => {
    const expired = vi.fn();
    const off = onAuthExpired(expired);
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response(null, { status: 401 }))));

    await expect(requestBlob('/x', { skipAuthRedirect: true })).rejects.toMatchObject({ status: 401 });

    expect(expired).not.toHaveBeenCalled();
    off();
  });
});
