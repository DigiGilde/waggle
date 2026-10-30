import { flushPromises, mount } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';

import AttachmentPreview, { MAX_VISIBLE_ATTACHMENTS, attachmentKind } from './AttachmentPreview.vue';
import type { CardAttachment } from '../../types/api';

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

describe('AttachmentPreview - image rendering', () => {
  it('renders empty when no attachments', () => {
    const wrapper = mount(AttachmentPreview, { props: { attachments: [] } });
    expect(wrapper.find('img').exists()).toBe(false);
  });

  it('renders all thumbs at or below the threshold', () => {
    const attachments = makeImages(MAX_VISIBLE_ATTACHMENTS);
    const wrapper = mount(AttachmentPreview, {
      props: { attachments, onOpenImages: vi.fn() },
    });
    expect(wrapper.findAll('img').length).toBe(MAX_VISIBLE_ATTACHMENTS);
    expect(wrapper.text()).not.toMatch(/\+\d/);
  });

  it('renders MAX-1 thumbs + +2 chip when count = MAX+1', () => {
    const attachments = makeImages(MAX_VISIBLE_ATTACHMENTS + 1);
    const wrapper = mount(AttachmentPreview, {
      props: { attachments, onOpenImages: vi.fn() },
    });
    expect(wrapper.findAll('img').length).toBe(MAX_VISIBLE_ATTACHMENTS - 1);
    expect(wrapper.text()).toContain(`+2`);
  });

  it('renders MAX-1 thumbs + +5 chip when count = MAX+4', () => {
    const attachments = makeImages(MAX_VISIBLE_ATTACHMENTS + 4);
    const wrapper = mount(AttachmentPreview, {
      props: { attachments, onOpenImages: vi.fn() },
    });
    expect(wrapper.findAll('img').length).toBe(MAX_VISIBLE_ATTACHMENTS - 1);
    expect(wrapper.text()).toContain(`+5`);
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
    const buttons = wrapper.findAll('button');
    expect(buttons.length).toBe(MAX_VISIBLE_ATTACHMENTS);
    const moreBtn = buttons[buttons.length - 1];
    expect(moreBtn.text()).toContain('+4');
    await moreBtn.trigger('click');
    expect(onOpenImages).toHaveBeenCalledTimes(1);
    expect(onOpenImages.mock.calls[0][1]).toBe(MAX_VISIBLE_ATTACHMENTS - 1);
  });

  it('renders plain <img> (not button) when onOpenImages is absent', () => {
    const attachments = makeImages(3);
    const wrapper = mount(AttachmentPreview, { props: { attachments } });
    expect(wrapper.findAll('img').length).toBe(3);
    expect(wrapper.findAll('button').length).toBe(0);
  });
});

describe('AttachmentPreview - account_id threading', () => {
  // The /api/mm/file/{id} proxy requires an account_id query param (per-MM-
  // server isolation). Without it the request 422s and the preview is blank.
  it('appends account_id to image thumb src', () => {
    const wrapper = mount(AttachmentPreview, {
      props: { attachments: makeImages(1), accountId: 'acc-9' },
    });
    expect(wrapper.find('img').attributes('src')).toBe(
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
    expect(wrapper.text()).not.toMatch(/\+\d/);
  });

  it('renders MAX-1 chips + +2 chip when count = MAX+1', () => {
    const attachments = makePdfs(MAX_VISIBLE_ATTACHMENTS + 1);
    const wrapper = mount(AttachmentPreview, { props: { attachments } });
    expect(wrapper.findAll('nldd-icon-button').length).toBe(MAX_VISIBLE_ATTACHMENTS - 1);
    expect(wrapper.text()).toContain('+2');
  });

  it('file +N chip is not interactive (span, not button)', () => {
    const attachments = makePdfs(MAX_VISIBLE_ATTACHMENTS + 1);
    const wrapper = mount(AttachmentPreview, {
      props: { attachments, onOpenImages: vi.fn() },
    });
    const moreElements = wrapper.findAll('span').filter((el) => el.text().match(/^\+\d+$/));
    expect(moreElements.length).toBeGreaterThan(0);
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
    expect(wrapper.text()).toContain('clip.mp4');
    expect(wrapper.text()).toContain('Video');
    const dl = wrapper.find('nldd-icon-button');
    expect(dl.attributes('href')).toBe('/api/mm/file/v1?account_id=a1&disposition=attachment');
    expect(dl.attributes('download')).toBeDefined();
  });

  it('video card click opens an in-page <video> player (not a download)', async () => {
    const wrapper = mount(AttachmentPreview, {
      props: {
        attachments: [{ id: 'v1', name: 'clip.mp4', mime_type: 'video/mp4' }],
        accountId: 'a1',
      },
      attachTo: document.body,
    });
    await wrapper.find('button').trigger('click');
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
    await wrapper.find('button').trigger('click');
    const frame = document.querySelector('iframe');
    expect(frame).not.toBeNull();
    // sandbox WITHOUT allow-same-origin + the ?preview=html endpoint.
    expect(frame?.getAttribute('sandbox')).toBe('allow-scripts');
    expect(frame?.getAttribute('src')).toContain('preview=html');
    // The risk warning only appears for the unsafe "new tab" path.
    expect(document.body.textContent).not.toContain('Buiten de beveiligde sandbox');
    wrapper.unmount();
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
    expect(wrapper.text()).toContain('Markdown');
    await wrapper.find('button').trigger('click');
    await flushPromises();
    expect(document.querySelector('.wg-prose')?.textContent).toContain('Notulen');
    // No iframe: text is fetched as a string and never becomes a document.
    expect(document.querySelector('iframe')).toBeNull();
    wrapper.unmount();
    vi.unstubAllGlobals();
  });
});

describe('AttachmentPreview - mixed', () => {
  it('renders both image-row and file-row independently', () => {
    const attachments = [...makeImages(2), ...makePdfs(2)];
    const wrapper = mount(AttachmentPreview, {
      props: { attachments, onOpenImages: vi.fn() },
    });
    expect(wrapper.findAll('img').length).toBe(2);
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
    expect(wrapper.findAll('img').length).toBe(MAX_VISIBLE_ATTACHMENTS - 1);
    expect(wrapper.findAll('nldd-icon-button').length).toBe(MAX_VISIBLE_ATTACHMENTS - 1);
    const matches = wrapper.text().match(/\+2/g) ?? [];
    expect(matches.length).toBeGreaterThanOrEqual(2);
  });
});
