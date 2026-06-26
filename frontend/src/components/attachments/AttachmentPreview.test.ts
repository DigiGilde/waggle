import { mount } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';

import AttachmentPreview, { MAX_VISIBLE_ATTACHMENTS } from './AttachmentPreview.vue';
import type { MattermostAttachment } from '../../types/api';

function makeImages(n: number): MattermostAttachment[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `img${i}`,
    name: `image-${i}.png`,
    mime_type: 'image/png',
  }));
}

function makePdfs(n: number): MattermostAttachment[] {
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
    const attachments = makeImages(12);
    const wrapper = mount(AttachmentPreview, {
      props: { attachments, onOpenImages },
    });
    const buttons = wrapper.findAll('button');
    expect(buttons.length).toBe(MAX_VISIBLE_ATTACHMENTS);
    const moreBtn = buttons[buttons.length - 1];
    expect(moreBtn.text()).toContain('+5');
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

  it('appends account_id to file chip href', () => {
    const wrapper = mount(AttachmentPreview, {
      props: { attachments: makePdfs(1), accountId: 'acc-9' },
    });
    expect(wrapper.find('a').attributes('href')).toBe(
      '/api/mm/file/pdf0?account_id=acc-9',
    );
  });
});

describe('AttachmentPreview - file chip rendering', () => {
  it('renders all chips at or below the threshold', () => {
    const attachments = makePdfs(MAX_VISIBLE_ATTACHMENTS);
    const wrapper = mount(AttachmentPreview, { props: { attachments } });
    expect(wrapper.findAll('a').length).toBe(MAX_VISIBLE_ATTACHMENTS);
    expect(wrapper.text()).not.toMatch(/\+\d/);
  });

  it('renders MAX-1 chips + +2 chip when count = MAX+1', () => {
    const attachments = makePdfs(MAX_VISIBLE_ATTACHMENTS + 1);
    const wrapper = mount(AttachmentPreview, { props: { attachments } });
    expect(wrapper.findAll('a').length).toBe(MAX_VISIBLE_ATTACHMENTS - 1);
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

describe('AttachmentPreview - mixed', () => {
  it('renders both image-row and file-row independently', () => {
    const attachments = [...makeImages(2), ...makePdfs(2)];
    const wrapper = mount(AttachmentPreview, {
      props: { attachments, onOpenImages: vi.fn() },
    });
    expect(wrapper.findAll('img').length).toBe(2);
    expect(wrapper.findAll('a').length).toBe(2);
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
    expect(wrapper.findAll('a').length).toBe(MAX_VISIBLE_ATTACHMENTS - 1);
    const matches = wrapper.text().match(/\+2/g) ?? [];
    expect(matches.length).toBeGreaterThanOrEqual(2);
  });
});
