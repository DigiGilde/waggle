import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';

import TextPreviewModal from './TextPreviewModal.vue';

const importQuietly = vi.hoisted(() => vi.fn(async () => true));
vi.mock('../../lib/staleBundle', () => ({ importQuietly }));

const MARKDOWN = '# Notulen 12 aug\n\n- punt een\n- punt twee\n';

function stubFetch(body: string | Error, contentRange?: string) {
  const fetchMock = vi.fn(() =>
    body instanceof Error
      ? Promise.reject(body)
      : Promise.resolve({
          ok: true,
          status: contentRange ? 206 : 200,
          headers: new Headers(contentRange ? { 'content-range': contentRange } : {}),
          text: () => Promise.resolve(body),
        } as Response),
  );
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

async function mountModal(props: Partial<InstanceType<typeof TextPreviewModal>['$props']> = {}) {
  const w = mount(TextPreviewModal, {
    props: {
      fileId: 'f'.repeat(26),
      accountId: 'acc-1',
      filename: 'notulen.md',
      kind: 'markdown' as const,
      language: 'markdown',
      onClose: vi.fn(),
      ...props,
    },
  });
  await flushPromises();
  return w;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('TextPreviewModal', () => {
  it('fetches the attachment through the file proxy for this account', async () => {
    const fetchMock = stubFetch(MARKDOWN);
    await mountModal();
    expect(fetchMock).toHaveBeenCalledWith(
      `/api/mm/file/${'f'.repeat(26)}?account_id=acc-1`,
      expect.anything(),
    );
  });

  // The proxy forwards Range upstream, so this caps the transfer and not just
  // what ends up in the DOM.
  it('asks for at most the render ceiling, so a huge file never crosses the wire', async () => {
    const fetchMock = stubFetch(MARKDOWN);
    await mountModal();
    const init = fetchMock.mock.calls[0][1] as RequestInit;
    expect((init.headers as Record<string, string>).Range).toBe('bytes=0-5242879');
  });

  it('says the content is partial when the server answers with a range', async () => {
    stubFetch('begin van het log\n', 'bytes 0-5242879/48000000');
    const w = await mountModal({ kind: 'text', language: '', filename: 'groot.log' });
    expect(w.find('nldd-banner').attributes('text')).toContain('Alleen het begin');
  });

  // No assertion on the sanitized tags: DOMPurify does not filter correctly
  // under happy-dom (measured in notesMarks.test.ts - it drops allowed tags and
  // keeps forbidden ones). What holds either way is that the markdown syntax is
  // gone from the rendered view and literal in the source view.
  it('renders markdown by default, with the syntax interpreted', async () => {
    stubFetch(MARKDOWN);
    const w = await mountModal();
    const prose = w.find('.wg-prose');
    expect(prose.text()).toContain('Notulen 12 aug');
    expect(prose.text()).not.toContain('#');
    expect(w.find('nldd-code-viewer').exists()).toBe(false);
  });

  it('switches to the source view and back', async () => {
    stubFetch(MARKDOWN);
    const w = await mountModal();
    // The real segmented control is a Lit element; the Vue listener reads
    // event.detail, so dispatch straight at the host (see test-setup.ts).
    const control = w.find('nldd-segmented-control').element;
    control.dispatchEvent(new CustomEvent('change', { detail: { value: 'source' } }));
    await flushPromises();
    expect(w.find('nldd-code-viewer').text()).toContain('# Notulen 12 aug');
    expect(w.find('.wg-prose').exists()).toBe(false);

    control.dispatchEvent(new CustomEvent('change', { detail: { value: 'rendered' } }));
    await flushPromises();
    expect(w.find('.wg-prose').exists()).toBe(true);
  });

  it('shows plain text as source only, with no view switch', async () => {
    stubFetch('id,naam\n1,sam\n');
    const w = await mountModal({ kind: 'text', language: '', filename: 'export.csv' });
    expect(w.find('nldd-segmented-control').exists()).toBe(false);
    expect(w.find('nldd-code-viewer').text()).toContain('id,naam');
  });

  it('passes the grammar to the code viewer', async () => {
    stubFetch('a: 1\n');
    const w = await mountModal({ kind: 'text', language: 'yaml', filename: 'compose.yml' });
    expect(w.find('nldd-code-viewer').attributes('language')).toBe('yaml');
  });

  it('reports a failed fetch instead of an empty preview', async () => {
    stubFetch(new Error('offline'));
    const w = await mountModal();
    expect(w.find('nldd-banner').attributes('variant')).toBe('critical');
    expect(w.find('nldd-code-viewer').exists()).toBe(false);
  });

  it('reports an error status from the proxy', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve({
          ok: false,
          status: 401,
          headers: new Headers(),
          text: () => Promise.resolve(''),
        } as Response),
      ),
    );
    const w = await mountModal();
    expect(w.find('nldd-banner').exists()).toBe(true);
  });

  it('offers a download that forces the attachment disposition', async () => {
    stubFetch(MARKDOWN);
    const w = await mountModal();
    const href = w.find('nldd-button[href]').attributes('href') ?? '';
    expect(href).toContain('disposition=attachment');
  });

  it('names the dialog after the file', async () => {
    stubFetch(MARKDOWN);
    const w = await mountModal();
    expect(w.find('nldd-window').attributes('accessible-label')).toContain('notulen.md');
  });
});

describe('TextPreviewModal - a file too big to load unasked', () => {
  const BIG = { kind: 'text' as const, language: '', filename: 'sync-debug.log', size: 2_048_000 };
  const HUGE = { kind: 'text' as const, language: '', filename: 'groot.log', size: 48_000_000 };

  it('promises only the beginning beyond the render ceiling', async () => {
    const w = await mountModal(HUGE);
    expect(w.find('nldd-banner').attributes('supporting-text')).toContain('het begin tonen');
    expect(w.find('nldd-button[text="Begin tonen"]').exists()).toBe(true);
    expect(w.find('nldd-button[text="Toch tonen"]').exists()).toBe(false);
  });

  it('asks before fetching, naming the size', async () => {
    const fetchMock = stubFetch('x');
    const w = await mountModal(BIG);
    expect(fetchMock).not.toHaveBeenCalled();
    const banner = w.find('nldd-banner');
    expect(banner.attributes('variant')).toBe('warning');
    // formatFileSize is the app's own formatter, dot and all - the same string
    // the card's file sub-label shows.
    expect(banner.attributes('text')).toContain('2.0 MB');
    expect(w.find('nldd-code-viewer').exists()).toBe(false);
  });

  it('loads it after "Toch tonen"', async () => {
    const fetchMock = stubFetch('regel een\n');
    const w = await mountModal(BIG);
    await w.find('nldd-button[text="Toch tonen"]').trigger('click');
    await flushPromises();
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(w.find('nldd-code-viewer').text()).toContain('regel een');
    expect(w.find('nldd-button[text="Toch tonen"]').exists()).toBe(false);
  });

  it('offers the download from the same banner', async () => {
    stubFetch('x');
    const w = await mountModal(BIG);
    const hrefs = w.findAll('nldd-button[href]').map((b) => b.attributes('href') ?? '');
    expect(hrefs.some((h) => h.includes('disposition=attachment'))).toBe(true);
  });

  it('says so when the code viewer cannot be loaded', async () => {
    importQuietly.mockResolvedValueOnce(false);
    stubFetch('een:\n  twee: 3\n');
    const w = await mountModal({ kind: 'text', filename: 'x.yaml', language: 'yaml' });
    expect(w.find('nldd-code-viewer').exists()).toBe(false);
    expect(w.get('nldd-banner').attributes('text')).toBe('Kon de broncode niet tonen');
  });
});
