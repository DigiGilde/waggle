import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';

import OfficePreviewModal from './OfficePreviewModal.vue';
import { MAX_PREVIEW_SOURCE_BYTES, pdfPreviewFetchUrl, pdfPreviewUrl } from './officePreview';
import { clearPdfPreviewCache } from '../../lib/pdfPreviewCache';

const FILE_ID = 'f'.repeat(26);

function mountModal(size?: number | null) {
  return mount(OfficePreviewModal, {
    props: {
      fileId: FILE_ID,
      accountId: 'acc-1',
      filename: 'notulen overleg.docx',
      size,
      onClose: vi.fn(),
    },
  });
}

function pdfResponse(): Response {
  return new Response(new Blob(['%PDF-1.7'], { type: 'application/pdf' }));
}

function problem(code: string, status: number, detail?: string): Response {
  return new Response(
    JSON.stringify({ type: `/problems/document-preview/${code}`, title: 'Geen voorbeeld', status, detail }),
    { status, headers: { 'content-type': 'application/problem+json' } },
  );
}

function button(w: ReturnType<typeof mountModal>, text: string) {
  return w.findAll('nldd-button').find((b) => b.attributes('text') === text);
}

describe('OfficePreviewModal', () => {
  afterEach(() => {
    clearPdfPreviewCache();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('shows a loading indicator while the PDF is being made', () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
    const w = mountModal();
    expect(w.find('nldd-activity-indicator').attributes('text')).toBe('Voorbeeld maken...');
    expect(w.find('nldd-activity-indicator').attributes('show-text')).toBeDefined();
    expect(w.find('iframe').exists()).toBe(false);
  });

  it('says it is still busy after 8 seconds', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
    const w = mountModal();
    await vi.advanceTimersByTimeAsync(7999);
    expect(w.find('nldd-activity-indicator').attributes('text')).toBe('Voorbeeld maken...');
    await vi.advanceTimersByTimeAsync(1);
    expect(w.find('nldd-activity-indicator').attributes('text')).toBe(
      'Nog bezig. Grote bestanden duren langer.',
    );
  });

  it('fetches under a constant name, not the real filename', () => {
    const fetchMock = vi.fn(() => new Promise(() => {}));
    vi.stubGlobal('fetch', fetchMock);
    mountModal();
    expect(fetchMock).toHaveBeenCalledWith(
      `/api/mm/file/${FILE_ID}/pdf/voorbeeld.pdf?account_id=acc-1`,
      expect.anything(),
    );
  });

  it('frames the converted PDF once it arrives', async () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(pdfResponse())));
    const w = mountModal();
    await flushPromises();
    expect(w.find('iframe').attributes('src')).toMatch(/^blob:/);
    expect(w.find('nldd-activity-indicator').exists()).toBe(false);
  });

  it('opens the endpoint with the real name in a new tab', async () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(pdfResponse())));
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const w = mountModal();
    await flushPromises();
    await button(w, 'Nieuw tabblad')?.trigger('click');
    expect(open).toHaveBeenCalledWith(
      `/api/mm/file/${FILE_ID}/pdf/notulen%20overleg.pdf?account_id=acc-1`,
      '_blank',
      'noopener,noreferrer',
    );
    open.mockRestore();
  });

  it('aborts the request when the modal closes', () => {
    let signal: AbortSignal | undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn((_url: string, init: RequestInit) => {
        signal = init.signal ?? undefined;
        return new Promise(() => {});
      }),
    );
    const w = mountModal();
    expect(signal?.aborted).toBe(false);
    w.unmount();
    expect(signal?.aborted).toBe(true);
  });

  it('shows nothing of an aborted request', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_url: string, init: RequestInit) =>
          new Promise((_resolve, reject) => {
            init.signal?.addEventListener('abort', () => reject(new DOMException('x', 'AbortError')));
          }),
      ),
    );
    const w = mountModal();
    w.unmount();
    await flushPromises();
    expect(w.find('nldd-banner').exists()).toBe(false);
  });

  describe('a source above the cap', () => {
    it('says so at once, without a request', async () => {
      const fetchMock = vi.fn();
      vi.stubGlobal('fetch', fetchMock);
      const w = mountModal(MAX_PREVIEW_SOURCE_BYTES + 1);
      await flushPromises();
      expect(fetchMock).not.toHaveBeenCalled();
      expect(w.find('nldd-banner').attributes('supporting-text')).toBe(
        'Dit bestand is te groot voor een voorbeeld.',
      );
      expect(button(w, 'Opnieuw proberen')).toBeUndefined();
      expect(button(w, 'Download')).toBeDefined();
    });

    it('lets a source exactly at the cap through', () => {
      const fetchMock = vi.fn(() => new Promise(() => {}));
      vi.stubGlobal('fetch', fetchMock);
      mountModal(MAX_PREVIEW_SOURCE_BYTES);
      expect(fetchMock).toHaveBeenCalledOnce();
    });
  });

  describe('errors', () => {
    it.each([
      ['too-large', 413, false],
      ['password-protected', 422, false],
      ['busy', 503, true],
      ['unavailable', 503, true],
      ['timeout', 504, false],
      ['something-new', 500, false],
    ])('%s (%i) shows the detail the backend sends', async (code, status, retry) => {
      const detail = `Zin voor ${code}.`;
      vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(problem(code, status, detail))));
      const w = mountModal();
      await flushPromises();
      const banner = w.find('nldd-banner');
      expect(banner.attributes('variant')).toBe('critical');
      expect(banner.attributes('supporting-text')).toBe(detail);
      expect(button(w, 'Opnieuw proberen') !== undefined).toBe(retry);
      expect(button(w, 'Download')?.attributes('href')).toBe(
        `/api/mm/file/${FILE_ID}?account_id=acc-1&disposition=attachment`,
      );
      expect(w.find('iframe').exists()).toBe(false);
    });

    it.each([
      ['no', undefined],
      ['an empty', ''],
      ['a blank', '  '],
    ])('falls back to the generic copy for a problem with %s detail', async (_label, detail) => {
      vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(problem('busy', 503, detail))));
      const w = mountModal();
      await flushPromises();
      expect(w.find('nldd-banner').attributes('supporting-text')).toBe(
        'Het voorbeeld kon niet worden gemaakt.',
      );
      expect(button(w, 'Opnieuw proberen')).toBeDefined();
    });

    it('keeps a problem of another kind generic, whatever its status', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn(() =>
          Promise.resolve(
            new Response(JSON.stringify({ type: '/problems/other/x', status: 404, detail: 'Other.' }), {
              status: 404,
              headers: { 'content-type': 'application/problem+json' },
            }),
          ),
        ),
      );
      const w = mountModal();
      await flushPromises();
      expect(w.find('nldd-banner').attributes('supporting-text')).toBe(
        'Het voorbeeld kon niet worden gemaakt.',
      );
    });

    it('offers a retry on a rate limit without a problem detail', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn(() =>
          Promise.resolve(
            new Response(JSON.stringify({ error: 'Rate limit exceeded: 30 per 1 minute' }), {
              status: 429,
              headers: { 'content-type': 'application/json' },
            }),
          ),
        ),
      );
      const w = mountModal();
      await flushPromises();
      expect(w.find('nldd-banner').attributes('supporting-text')).toBe(
        'Je vraagt te veel voorbeelden achter elkaar. Probeer het over een minuut opnieuw.',
      );
      expect(button(w, 'Opnieuw proberen')).toBeDefined();
    });

    it('shows the detail of a rate-limited problem and offers a retry', async () => {
      vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(problem('rate-limited', 429, 'Even rustig aan.'))));
      const w = mountModal();
      await flushPromises();
      expect(w.find('nldd-banner').attributes('supporting-text')).toBe('Even rustig aan.');
      expect(button(w, 'Opnieuw proberen')).toBeDefined();
    });

    it('says a vanished file is gone', async () => {
      vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response('nope', { status: 404 }))));
      const w = mountModal();
      await flushPromises();
      expect(w.find('nldd-banner').attributes('supporting-text')).toBe(
        'Het bestand is niet meer beschikbaar.',
      );
    });

    it('falls back to the generic copy for other plain errors', async () => {
      vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response(null, { status: 502 }))));
      const w = mountModal();
      await flushPromises();
      expect(w.find('nldd-banner').attributes('supporting-text')).toBe(
        'Het voorbeeld kon niet worden gemaakt.',
      );
    });

    it('treats a network failure like any other failure', async () => {
      vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new TypeError('offline'))));
      const w = mountModal();
      await flushPromises();
      expect(w.find('nldd-banner').attributes('supporting-text')).toBe(
        'Het voorbeeld kon niet worden gemaakt.',
      );
    });

    it('keeps the header download off an error: the banner carries it', async () => {
      vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(problem('timeout', 504, 'Te lang.'))));
      const w = mountModal();
      await flushPromises();
      expect(w.findAll('nldd-button').filter((b) => b.attributes('text') === 'Download')).toHaveLength(1);
      expect(w.find('nldd-banner').find('nldd-button[text="Download"]').exists()).toBe(true);
    });

    it('retries the fetch on "Opnieuw proberen"', async () => {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(problem('busy', 503, 'Bezig.'))
        .mockResolvedValueOnce(pdfResponse());
      vi.stubGlobal('fetch', fetchMock);
      const w = mountModal();
      await flushPromises();
      expect(w.find('iframe').exists()).toBe(false);

      await button(w, 'Opnieuw proberen')?.trigger('click');
      await flushPromises();

      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(w.find('nldd-banner').exists()).toBe(false);
      expect(w.find('iframe').attributes('src')).toMatch(/^blob:/);
    });

    it('shows the loading state again while a retry runs', async () => {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(problem('unavailable', 503, 'Niet beschikbaar.'))
        .mockImplementationOnce(() => new Promise(() => {}));
      vi.stubGlobal('fetch', fetchMock);
      const w = mountModal();
      await flushPromises();
      await button(w, 'Opnieuw proberen')?.trigger('click');
      expect(w.find('nldd-banner').exists()).toBe(false);
      expect(w.find('nldd-activity-indicator').attributes('text')).toBe('Voorbeeld maken...');
    });
  });

  it('downloads the original, not the PDF', () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
    const w = mountModal();
    const href = w.find('nldd-button').attributes('href');
    expect(href).toContain('disposition=attachment');
    expect(href).not.toContain('/pdf/');
  });
});

describe('preview URLs', () => {
  it('end in the PDF name for the tab, so the viewer titles itself after the document', () => {
    expect(pdfPreviewUrl('abc', 'notulen overleg.docx', 'a1')).toBe(
      '/api/mm/file/abc/pdf/notulen%20overleg.pdf?account_id=a1',
    );
    expect(pdfPreviewUrl('abc', 'begroting.v2.ods', null)).toBe(
      '/api/mm/file/abc/pdf/begroting.v2.pdf?account_id=',
    );
    expect(pdfPreviewUrl('abc', 'README', 'a1')).toBe('/api/mm/file/abc/pdf/README.pdf?account_id=a1');
  });

  it('use a constant name for the in-modal fetch', () => {
    expect(pdfPreviewFetchUrl('abc', 'a1')).toBe('/api/mm/file/abc/pdf/voorbeeld.pdf?account_id=a1');
    expect(pdfPreviewFetchUrl('abc', null)).toBe('/api/mm/file/abc/pdf/voorbeeld.pdf?account_id=');
  });
});
