import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';

import type { UploadFile } from '../../composables/useFileUpload';
import AttachmentChipList from './AttachmentChipList.vue';

function file(over: Partial<UploadFile> = {}): UploadFile {
  return { localId: 'l1', name: 'a.txt', size: 3, mime: 'text/plain', status: 'done', ...over };
}

describe('AttachmentChipList', () => {
  it('renders nothing when there are no files', () => {
    const w = mount(AttachmentChipList, { props: { files: [] } });
    expect(w.find('span').exists()).toBe(false);
  });

  it('renders one chip per file with the filename', () => {
    const w = mount(AttachmentChipList, {
      props: { files: [file({ localId: 'a', name: 'one.txt' }), file({ localId: 'b', name: 'two.png' })] },
    });
    expect(w.text()).toContain('one.txt');
    expect(w.text()).toContain('two.png');
  });

  it('shows an image thumbnail when a previewUrl is present, else the paperclip icon', () => {
    const w = mount(AttachmentChipList, {
      props: {
        files: [
          file({ localId: 'img', name: 'pic.png', previewUrl: 'blob:preview' }),
          file({ localId: 'doc', name: 'doc.pdf' }),
        ],
      },
    });
    const imgs = w.findAll('img');
    expect(imgs).toHaveLength(1);
    expect(imgs[0].attributes('src')).toBe('blob:preview');
    // The non-image chip falls back to a paperclip nldd-icon.
    expect(w.find('nldd-icon[icon="paperclip"]').exists()).toBe(true);
  });

  it('shows a "Mislukt" label and a retry button for an errored file', () => {
    const w = mount(AttachmentChipList, {
      props: { files: [file({ status: 'error', error: 'te groot' })] },
    });
    expect(w.text()).toContain('Mislukt');
    expect(w.find('nldd-button[accessible-label^="Opnieuw uploaden"]').exists()).toBe(true);
  });

  it('emits remove with the localId when the remove button is clicked', async () => {
    const w = mount(AttachmentChipList, { props: { files: [file({ localId: 'x9' })] } });
    await w.find('nldd-icon-button[accessible-label^="Verwijder"]').trigger('click');
    expect(w.emitted('remove')?.[0]).toEqual(['x9']);
  });

  it('emits retry with the localId when the retry button is clicked', async () => {
    const w = mount(AttachmentChipList, { props: { files: [file({ localId: 'x9', status: 'error' })] } });
    await w.find('nldd-button[accessible-label^="Opnieuw uploaden"]').trigger('click');
    expect(w.emitted('retry')?.[0]).toEqual(['x9']);
  });
});
