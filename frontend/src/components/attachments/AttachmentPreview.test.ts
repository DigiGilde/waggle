import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';

import AttachmentPreview, { MAX_VISIBLE_ATTACHMENTS, attachmentKind } from './AttachmentPreview.vue';
import { clearPdfPreviewCache } from '../../lib/pdfPreviewCache';
import { documentPreviewAvailable } from '../../stores/documentPreview';
import type { CardAttachment } from '../../types/api';

const pdfEmbed = vi.hoisted(() => ({ value: true }));
vi.mock('../../lib/platform', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/platform')>()),
  canEmbedPdf: () => pdfEmbed.value,
}));

function makeImages(n: number): CardAttachment[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `img${i}`,
    name: `image-${i}.png`,
    mime_type: 'image/png',
  }));
}

function makePdfs(n: number): CardAttachment[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `pdf${i}`,
    name: `doc-${i}.pdf`,
    mime_type: 'application/pdf',
  }));
}

// The "+N" lives in a `text` attribute (nldd-button or nldd-badge), not in the DOM text.
function moreCounts(wrapper: VueWrapper): string[] {
  return wrapper
    .findAll('nldd-button, nldd-badge')
    .map((el) => el.attributes('text') ?? '')
    .filter((text) => /^\+\d+$/.test(text));
}

describe('AttachmentPreview - image rendering', () => {
  it('renders empty when no attachments', () => {
    const wrapper = mount(AttachmentPreview, { props: { attachments: [] } });
    expect(wrapper.find('nldd-image').exists()).toBe(false);
  });

  it('renders all thumbs at or below the threshold', () => {
    const attachments = makeImages(MAX_VISIBLE_ATTACHMENTS);
    const wrapper = mount(AttachmentPreview, {
      props: { attachments, onOpenImages: vi.fn() },
    });
    expect(wrapper.findAll('nldd-image').length).toBe(MAX_VISIBLE_ATTACHMENTS);
    expect(moreCounts(wrapper)).toEqual([]);
  });

  it('renders MAX-1 thumbs + +2 chip when count = MAX+1', () => {
    const attachments = makeImages(MAX_VISIBLE_ATTACHMENTS + 1);
    const wrapper = mount(AttachmentPreview, {
      props: { attachments, onOpenImages: vi.fn() },
    });
    expect(wrapper.findAll('nldd-image').length).toBe(MAX_VISIBLE_ATTACHMENTS - 1);
    expect(moreCounts(wrapper)).toEqual(['+2']);
  });

  it('renders MAX-1 thumbs + +5 chip when count = MAX+4', () => {
    const attachments = makeImages(MAX_VISIBLE_ATTACHMENTS + 4);
    const wrapper = mount(AttachmentPreview, {
      props: { attachments, onOpenImages: vi.fn() },
    });
    expect(wrapper.findAll('nldd-image').length).toBe(MAX_VISIBLE_ATTACHMENTS - 1);
    expect(moreCounts(wrapper)).toEqual(['+5']);
  });

  it('thumb-click calls onOpenImages with full image-list and clicked index', async () => {
    const onOpenImages = vi.fn();
    const attachments = makeImages(4);
    const wrapper = mount(AttachmentPreview, {
      props: { attachments, onOpenImages, accountId: 'acc-1' },
    });
    const thumbButtons = wrapper.findAll('button');
    await thumbButtons[2].trigger('click');
    expect(onOpenImages).toHaveBeenCalledTimes(1);
    const [imgsArg, indexArg] = onOpenImages.mock.calls[0];
    expect(imgsArg).toHaveLength(4);
    expect(imgsArg[2]).toEqual({
      src: '/api/mm/file/img2?account_id=acc-1',
      alt: 'image-2.png',
    });
    expect(indexArg).toBe(2);
  });

  it('+N chip-click opens lightbox at first hidden image (index = MAX-1)', async () => {
    const onOpenImages = vi.fn();
    // Three past the cap: MAX-1 thumbnails render, the last slot is a "+N" chip
    // covering the (total - (MAX-1)) = 4 hidden images.
    const attachments = makeImages(MAX_VISIBLE_ATTACHMENTS + 3);
    const wrapper = mount(AttachmentPreview, {
      props: { attachments, onOpenImages },
    });
    expect(wrapper.findAll('button').length).toBe(MAX_VISIBLE_ATTACHMENTS - 1);
    const moreBtn = wrapper.find('nldd-button');
    expect(moreBtn.attributes('text')).toBe('+4');
    expect(moreBtn.attributes('accessible-label')).toBe('4 verborgen afbeeldingen tonen');
    await moreBtn.trigger('click');
    expect(onOpenImages).toHaveBeenCalledTimes(1);
    expect(onOpenImages.mock.calls[0][1]).toBe(MAX_VISIBLE_ATTACHMENTS - 1);
  });

  it('renders plain images (no button) when onOpenImages is absent', () => {
    const attachments = makeImages(3);
    const wrapper = mount(AttachmentPreview, { props: { attachments } });
    expect(wrapper.findAll('nldd-image').length).toBe(3);
    expect(wrapper.findAll('button, nldd-button').length).toBe(0);
  });

  it('a hidden-images count without a lightbox is a badge, not a button', () => {
    const wrapper = mount(AttachmentPreview, {
      props: { attachments: makeImages(MAX_VISIBLE_ATTACHMENTS + 1) },
    });
    expect(wrapper.find('nldd-button').exists()).toBe(false);
    expect(wrapper.find('nldd-badge').attributes('text')).toBe('+2');
  });

  // A thumbnail takes the shape of its image before it loads, and keeps a box
  // when it fails to, so a broken one is never a zero-width button.
  it('reserves the aspect ratio when the dimensions are known, a square otherwise', () => {
    const wrapper = mount(AttachmentPreview, {
      props: {
        attachments: [
          { id: 'w', name: 'wide.png', mime_type: 'image/png', width: 1600, height: 900 },
          { id: 'u', name: 'unknown.png', mime_type: 'image/png' },
          { id: 'z', name: 'zero.png', mime_type: 'image/png', width: 0, height: 0 },
        ],
      },
    });
    expect(wrapper.findAll('nldd-image').map((img) => img.attributes('aspect-ratio'))).toEqual([
      '1600/900',
      '1/1',
      '1/1',
    ]);
  });
});

describe('AttachmentPreview - account_id threading', () => {
  // The /api/mm/file/{id} proxy requires an account_id query param (per-MM-
  // server isolation). Without it the request 422s and the preview is blank.
  it('appends account_id to image thumb src', () => {
    const wrapper = mount(AttachmentPreview, {
      props: { attachments: makeImages(1), accountId: 'acc-9' },
    });
    expect(wrapper.find('nldd-image').attributes('src')).toBe(
      '/api/mm/file/img0?account_id=acc-9',
    );
  });

  it('appends account_id + disposition to the file-card download link', () => {
    const wrapper = mount(AttachmentPreview, {
      props: { attachments: makePdfs(1), accountId: 'acc-9' },
    });
    expect(wrapper.find('nldd-icon-button').attributes('href')).toBe(
      '/api/mm/file/pdf0?account_id=acc-9&disposition=attachment',
    );
  });
});

describe('AttachmentPreview - file chip rendering', () => {
  it('renders all chips at or below the threshold', () => {
    const attachments = makePdfs(MAX_VISIBLE_ATTACHMENTS);
    const wrapper = mount(AttachmentPreview, { props: { attachments } });
    expect(wrapper.findAll('nldd-icon-button').length).toBe(MAX_VISIBLE_ATTACHMENTS);
    expect(moreCounts(wrapper)).toEqual([]);
    // nldd-collection hides whatever is past its page size, silently.
    expect(wrapper.find('nldd-collection').attributes('max-items')).toBe(
      String(MAX_VISIBLE_ATTACHMENTS),
    );
  });

  it('renders MAX-1 chips + +2 chip when count = MAX+1', () => {
    const attachments = makePdfs(MAX_VISIBLE_ATTACHMENTS + 1);
    const wrapper = mount(AttachmentPreview, { props: { attachments } });
    expect(wrapper.findAll('nldd-icon-button').length).toBe(MAX_VISIBLE_ATTACHMENTS - 1);
    expect(moreCounts(wrapper)).toEqual(['+2']);
  });

  it('file +N chip is not interactive (a badge below the cards, not a button)', () => {
    const attachments = makePdfs(MAX_VISIBLE_ATTACHMENTS + 1);
    const wrapper = mount(AttachmentPreview, {
      props: { attachments, onOpenImages: vi.fn() },
    });
    const badge = wrapper.find('nldd-collection > nldd-badge');
    expect(badge.attributes('text')).toBe('+2');
    expect(badge.attributes('slot')).toBe('footer');
    expect(moreCounts(wrapper)).toEqual(['+2']);
  });
});

describe('attachmentKind classification', () => {
  it('classifies by mime type and html extension fallback', () => {
    expect(attachmentKind({ id: '1', name: 'a.mp4', mime_type: 'video/mp4' })).toBe('video');
    expect(attachmentKind({ id: '2', name: 'r.html', mime_type: 'text/html' })).toBe('html');
    // extension fallback when MM reports a generic mime for an .htm report
    expect(attachmentKind({ id: '3', name: 'r.htm', mime_type: 'application/octet-stream' })).toBe(
      'html',
    );
    expect(attachmentKind({ id: '4', name: 'd.pdf', mime_type: 'application/pdf' })).toBe('pdf');
    expect(attachmentKind({ id: '5', name: 'p.png', mime_type: 'image/png' })).toBe('image');
    expect(attachmentKind({ id: '6', name: 'z.zip', mime_type: 'application/zip' })).toBe('other');
  });

  it('splits text attachments into markdown and plain text', () => {
    expect(attachmentKind({ id: '7', name: 'notulen.md', mime_type: 'text/markdown' })).toBe(
      'markdown',
    );
    expect(attachmentKind({ id: '8', name: 'export.csv', mime_type: 'text/csv' })).toBe('text');
    // Size does not change the kind - the preview itself asks before loading a
    // big file, so a text card promises the same thing at every size.
    expect(
      attachmentKind({ id: '9', name: 'huge.log', mime_type: 'text/plain', size: 9_000_000 }),
    ).toBe('text');
  });
});

describe('AttachmentPreview - file cards', () => {
  it('renders a type label + download link per non-image card', () => {
    const wrapper = mount(AttachmentPreview, {
      props: {
        attachments: [{ id: 'v1', name: 'clip.mp4', mime_type: 'video/mp4', size: 12_400_000 }],
        accountId: 'a1',
      },
    });
    const main = wrapper.find('nldd-button');
    expect(main.attributes('text')).toBe('clip.mp4');
    expect(main.attributes('supporting-text')).toBe('Video · 12 MB');
    expect(main.attributes('accessible-label')).toBe('clip.mp4 afspelen');
    const dl = wrapper.find('nldd-icon-button');
    expect(dl.attributes('href')).toBe('/api/mm/file/v1?account_id=a1&disposition=attachment');
    expect(dl.attributes('download')).toBeDefined();
    expect(dl.attributes('accessible-label')).toBe('clip.mp4 downloaden');
  });

  // NLDD's own colours, so they follow the surface the card sits on.
  it('colours the kind icon: video accent, html critical, the rest secondary', () => {
    const wrapper = mount(AttachmentPreview, {
      props: {
        attachments: [
          { id: 'v1', name: 'clip.mp4', mime_type: 'video/mp4' },
          { id: 'h1', name: 'report.html', mime_type: 'text/html' },
          { id: 'p1', name: 'notulen.pdf', mime_type: 'application/pdf' },
        ],
      },
    });
    const icons = wrapper.findAll('nldd-button nldd-icon');
    expect(icons.map((icon) => [icon.attributes('icon'), icon.attributes('color')])).toEqual([
      ['play', 'accent'],
      ['code', 'critical'],
      ['file-pdf', 'secondary'],
    ]);
  });

  // A clickable nldd-card inside QueuedRow's clickable card makes that card
  // show its focus ring and pressed shade as well.
  it('a file is a button beside its download link, not a clickable card', () => {
    const wrapper = mount(AttachmentPreview, {
      props: { attachments: makePdfs(2) },
    });
    expect(wrapper.findAll('nldd-card[button], nldd-card[href]')).toHaveLength(0);
    expect(wrapper.findAll('nldd-collection > nldd-container')).toHaveLength(2);
    for (const file of wrapper.findAll('nldd-collection > nldd-container')) {
      expect(file.findAll('nldd-button')).toHaveLength(1);
      expect(file.findAll('nldd-icon-button')).toHaveLength(1);
    }
  });

  it('video card click opens an in-page <video> player (not a download)', async () => {
    const wrapper = mount(AttachmentPreview, {
      props: {
        attachments: [{ id: 'v1', name: 'clip.mp4', mime_type: 'video/mp4' }],
        accountId: 'a1',
      },
      attachTo: document.body,
    });
    await wrapper.find('nldd-button').trigger('click');
    const video = document.querySelector('video');
    expect(video).not.toBeNull();
    expect(video?.getAttribute('src')).toBe('/api/mm/file/v1?account_id=a1');
    wrapper.unmount();
  });

  it('html card click opens a sandboxed preview iframe directly', async () => {
    const wrapper = mount(AttachmentPreview, {
      props: {
        attachments: [{ id: 'h1', name: 'report.html', mime_type: 'text/html' }],
        accountId: 'a1',
      },
      attachTo: document.body,
    });
    await wrapper.find('nldd-button').trigger('click');
    const frame = document.querySelector('iframe');
    expect(frame).not.toBeNull();
    // sandbox WITHOUT allow-same-origin + the ?preview=html endpoint.
    expect(frame?.getAttribute('sandbox')).toBe('allow-scripts');
    expect(frame?.getAttribute('src')).toContain('preview=html');
    // The risk warning only appears for the unsafe "new tab" path.
    expect(document.body.textContent).not.toContain('Buiten de beveiligde sandbox');
    wrapper.unmount();
  });

  it('pdf card click opens the in-page viewer where an iframe can show every page', async () => {
    pdfEmbed.value = true;
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const wrapper = mount(AttachmentPreview, {
      props: { attachments: makePdfs(1), accountId: 'a1' },
      attachTo: document.body,
    });
    await wrapper.find('nldd-button').trigger('click');
    expect(document.querySelector('iframe')?.getAttribute('src')).toBe(
      '/api/mm/file/pdf0/doc-0.pdf?account_id=a1',
    );
    expect(open).not.toHaveBeenCalled();
    wrapper.unmount();
    open.mockRestore();
  });

  // iOS draws only the first page inside an iframe; its own viewer shows them all.
  it('pdf card click goes straight to a new tab where an iframe cannot', async () => {
    pdfEmbed.value = false;
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const wrapper = mount(AttachmentPreview, {
      props: { attachments: makePdfs(1), accountId: 'a1' },
      attachTo: document.body,
    });
    await wrapper.find('nldd-button').trigger('click');
    expect(open).toHaveBeenCalledWith(
      '/api/mm/file/pdf0/doc-0.pdf?account_id=a1',
      '_blank',
      'noopener,noreferrer',
    );
    expect(document.querySelector('iframe')).toBeNull();
    wrapper.unmount();
    open.mockRestore();
    pdfEmbed.value = true;
  });

  it('markdown card click opens the text preview instead of downloading', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve({
          ok: true,
          status: 200,
          headers: new Headers(),
          text: () => Promise.resolve('# Notulen\n'),
        } as Response),
      ),
    );
    const wrapper = mount(AttachmentPreview, {
      props: {
        attachments: [{ id: 'm1', name: 'notulen.md', mime_type: 'text/markdown' }],
        accountId: 'a1',
      },
      attachTo: document.body,
    });
    expect(wrapper.find('nldd-button').attributes('supporting-text')).toBe('Markdown');
    await wrapper.find('nldd-button').trigger('click');
    await flushPromises();
    expect(document.querySelector('.wg-prose')?.textContent).toContain('Notulen');
    // No iframe: text is fetched as a string and never becomes a document.
    expect(document.querySelector('iframe')).toBeNull();
    wrapper.unmount();
    vi.unstubAllGlobals();
  });
});

describe('AttachmentPreview - keyboard', () => {
  // CardRow opens the card on any Enter inside the row, so Enter on a file
  // card must not reach it.
  it('keeps Enter on a file card and on its download link from bubbling', async () => {
    const outer = vi.fn();
    document.body.addEventListener('keydown', outer);
    const wrapper = mount(AttachmentPreview, {
      props: { attachments: makePdfs(1), accountId: 'a1' },
      attachTo: document.body,
    });
    await wrapper.find('nldd-button').trigger('keydown', { key: 'Enter' });
    await wrapper.find('nldd-icon-button').trigger('keydown', { key: 'Enter' });
    expect(outer).not.toHaveBeenCalled();
    await wrapper.find('nldd-button').trigger('keydown', { key: 'ArrowDown' });
    expect(outer).toHaveBeenCalledOnce();
    wrapper.unmount();
    document.body.removeEventListener('keydown', outer);
  });
});

describe('AttachmentPreview - office documents', () => {
  afterEach(() => {
    documentPreviewAvailable.value = false;
    clearPdfPreviewCache();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('classifies Word, ODF, Excel and PowerPoint by extension', () => {
    const kind = (name: string) =>
      attachmentKind({ id: 'x', name, mime_type: 'application/octet-stream' });
    expect(kind('notulen.docx')).toBe('document');
    expect(kind('OUD.DOC')).toBe('document');
    expect(kind('brief.odt')).toBe('document');
    expect(kind('begroting.xlsx')).toBe('spreadsheet');
    expect(kind('begroting.ods')).toBe('spreadsheet');
    expect(kind('dia.pptx')).toBe('presentation');
    expect(kind('dia.odp')).toBe('presentation');
    expect(kind('archief.zip')).toBe('other');
  });

  it('labels the card with the kind', () => {
    const wrapper = mount(AttachmentPreview, {
      props: { attachments: [{ id: 'd1', name: 'begroting.ods' }], accountId: 'a1' },
    });
    expect(wrapper.find('nldd-button').attributes('supporting-text')).toContain('Rekenblad');
  });

  it('downloads on click when the deployment has no converter', async () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const wrapper = mount(AttachmentPreview, {
      props: { attachments: [{ id: 'd1', name: 'notulen.docx' }], accountId: 'a1' },
      attachTo: document.body,
    });
    const button = wrapper.find('nldd-button');
    expect(button.attributes('accessible-label')).toBe('notulen.docx downloaden');
    await button.trigger('click');
    expect(click).toHaveBeenCalledOnce();
    expect(document.querySelector('iframe')).toBeNull();
    wrapper.unmount();
  });

  it('opens the converted PDF in a preview when a converter is available', async () => {
    documentPreviewAvailable.value = true;
    const fetchMock = vi.fn(() =>
      Promise.resolve(new Response(new Blob(['%PDF-1.7'], { type: 'application/pdf' }))),
    );
    vi.stubGlobal('fetch', fetchMock);
    const wrapper = mount(AttachmentPreview, {
      props: { attachments: [{ id: 'd1', name: 'notulen.docx' }], accountId: 'a1' },
      attachTo: document.body,
    });
    const button = wrapper.find('nldd-button');
    expect(button.attributes('accessible-label')).toBe('notulen.docx previewen');
    await button.trigger('click');
    await flushPromises();
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/mm/file/d1/pdf/voorbeeld.pdf?account_id=a1',
      expect.anything(),
    );
    expect(document.querySelector('iframe')?.getAttribute('src')).toMatch(/^blob:/);
    wrapper.unmount();
  });

  it('previews presentations too', async () => {
    documentPreviewAvailable.value = true;
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
    const wrapper = mount(AttachmentPreview, {
      props: { attachments: [{ id: 'p1', name: 'dia.pptx' }], accountId: 'a1' },
      attachTo: document.body,
    });
    const button = wrapper.find('nldd-button');
    expect(button.attributes('accessible-label')).toBe('dia.pptx previewen');
    await button.trigger('click');
    expect(fetch).toHaveBeenCalledOnce();
    wrapper.unmount();
  });

  it.each(['begroting.xlsx', 'oud.xls', 'cijfers.ods'])(
    'downloads %s even when a converter is available, and says so',
    async (name) => {
      documentPreviewAvailable.value = true;
      const fetchMock = vi.fn();
      vi.stubGlobal('fetch', fetchMock);
      const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
      const wrapper = mount(AttachmentPreview, {
        props: { attachments: [{ id: 's1', name }], accountId: 'a1' },
        attachTo: document.body,
      });
      expect(wrapper.find('nldd-button').attributes('supporting-text')).toContain('Rekenblad');
      const button = wrapper.find('nldd-button');
      expect(button.attributes('accessible-label')).toBe(`${name} downloaden`);
      await button.trigger('click');
      expect(click).toHaveBeenCalledOnce();
      expect(fetchMock).not.toHaveBeenCalled();
      expect(document.querySelector('nldd-window')).toBeNull();
      wrapper.unmount();
    },
  );

  it('keeps the spreadsheet icon: ODF has its own, Excel the table glyph', () => {
    const icon = (name: string) =>
      mount(AttachmentPreview, { props: { attachments: [{ id: 's1', name }] } })
        .find('nldd-icon')
        .attributes('icon');
    expect(icon('begroting.xlsx')).toBe('table');
    expect(icon('cijfers.ods')).toBe('file-ods');
  });

  it('tells the modal the size, so a file above the cap needs no request', async () => {
    documentPreviewAvailable.value = true;
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const wrapper = mount(AttachmentPreview, {
      props: {
        attachments: [{ id: 'd1', name: 'groot.docx', size: 20 * 1024 * 1024 + 1 }],
        accountId: 'a1',
      },
      attachTo: document.body,
    });
    await wrapper.find('nldd-button').trigger('click');
    await flushPromises();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(document.querySelector('nldd-banner')?.getAttribute('supporting-text')).toBe(
      'Dit bestand is te groot voor een voorbeeld.',
    );
    wrapper.unmount();
  });

  it('on a phone opens the endpoint in a tab of its own, as a PDF does', async () => {
    documentPreviewAvailable.value = true;
    pdfEmbed.value = false;
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const wrapper = mount(AttachmentPreview, {
      props: { attachments: [{ id: 'd1', name: 'notulen overleg.docx' }], accountId: 'a1' },
      attachTo: document.body,
    });
    const button = wrapper.find('nldd-button');
    expect(button.attributes('accessible-label')).toBe('notulen overleg.docx previewen');
    await button.trigger('click');
    await flushPromises();
    expect(open).toHaveBeenCalledWith(
      '/api/mm/file/d1/pdf/notulen%20overleg.pdf?account_id=a1',
      '_blank',
      'noopener,noreferrer',
    );
    expect(fetchMock).not.toHaveBeenCalled();
    expect(document.querySelector('nldd-window')).toBeNull();
    wrapper.unmount();
    pdfEmbed.value = true;
  });

  it('on a phone downloads a file above the cap instead', async () => {
    documentPreviewAvailable.value = true;
    pdfEmbed.value = false;
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const wrapper = mount(AttachmentPreview, {
      props: {
        attachments: [{ id: 'd1', name: 'groot.docx', size: 20 * 1024 * 1024 + 1 }],
        accountId: 'a1',
      },
      attachTo: document.body,
    });
    const button = wrapper.find('nldd-button');
    expect(button.attributes('accessible-label')).toBe('groot.docx downloaden');
    await button.trigger('click');
    expect(click).toHaveBeenCalledOnce();
    expect(open).not.toHaveBeenCalled();
    wrapper.unmount();
    pdfEmbed.value = true;
  });
});

describe('AttachmentPreview - mixed', () => {
  it('renders both image-row and file-row independently', () => {
    const attachments = [...makeImages(2), ...makePdfs(2)];
    const wrapper = mount(AttachmentPreview, {
      props: { attachments, onOpenImages: vi.fn() },
    });
    expect(wrapper.findAll('nldd-image').length).toBe(2);
    expect(wrapper.findAll('nldd-icon-button').length).toBe(2);
  });

  it('thresholds apply per group, not combined', () => {
    const attachments = [
      ...makeImages(MAX_VISIBLE_ATTACHMENTS + 1),
      ...makePdfs(MAX_VISIBLE_ATTACHMENTS + 1),
    ];
    const wrapper = mount(AttachmentPreview, {
      props: { attachments, onOpenImages: vi.fn() },
    });
    expect(wrapper.findAll('nldd-image').length).toBe(MAX_VISIBLE_ATTACHMENTS - 1);
    expect(wrapper.findAll('nldd-icon-button').length).toBe(MAX_VISIBLE_ATTACHMENTS - 1);
    expect(moreCounts(wrapper)).toEqual(['+2', '+2']);
  });
});
