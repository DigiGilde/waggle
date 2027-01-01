import { mount } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';

import type { UploadFile } from '../../composables/useFileUpload';
import ComposerAttachments from './ComposerAttachments.vue';

function file(over: Partial<UploadFile> = {}): UploadFile {
  return { localId: 'l1', name: 'a.txt', size: 3, mime: 'text/plain', status: 'done', ...over };
}

function mountAttachments(
  props: Partial<{ files: UploadFile[]; status: string; error: string | null }> = {},
) {
  return mount(ComposerAttachments, { props: { files: [], status: '', error: null, ...props } });
}

describe('ComposerAttachments', () => {
  it('opens the file picker when asked', () => {
    const wrapper = mountAttachments();
    const click = vi.spyOn(wrapper.get('input').element as HTMLInputElement, 'click');
    (wrapper.vm as unknown as { open: () => void }).open();
    expect(click).toHaveBeenCalledOnce();
  });

  it('hands over the picked files and empties the input, so the same file can be picked again', async () => {
    const wrapper = mountAttachments();
    const input = wrapper.get('input');
    const picked = [new File(['x'], 'een.txt'), new File(['y'], 'twee.txt')];
    const setValue = vi.fn();
    Object.defineProperty(input.element, 'files', { value: picked });
    Object.defineProperty(input.element, 'value', { set: setValue });

    await input.trigger('change');
    expect(wrapper.emitted('add')).toEqual([[picked]]);
    expect(setValue).toHaveBeenCalledWith('');
  });

  it('passes removing and retrying a file on', async () => {
    const wrapper = mountAttachments({ files: [file({ status: 'error' })] });
    await wrapper.get('[accessible-label="Opnieuw uploaden: a.txt"]').trigger('click');
    await wrapper.get('[accessible-label="Verwijder a.txt"]').trigger('click');
    expect(wrapper.emitted('retry')).toEqual([['l1']]);
    expect(wrapper.emitted('remove')).toEqual([['l1']]);
  });

  it('keeps both live regions in place while they are empty', async () => {
    const wrapper = mountAttachments();
    const status = wrapper.get('[role="status"]');
    const alert = wrapper.get('[role="alert"]');
    expect([status.text(), alert.text()]).toEqual(['', '']);

    await wrapper.setProps({ status: 'Een bijlage wordt geüpload...', error: 'Te veel bijlagen.' });
    expect(wrapper.get('[role="status"]').element).toBe(status.element);
    expect(wrapper.get('[role="alert"]').element).toBe(alert.element);
    expect([status.text(), alert.text()]).toEqual([
      'Een bijlage wordt geüpload...',
      'Te veel bijlagen.',
    ]);
  });

  it('draws a failed upload as an error, not as a quiet remark', async () => {
    const wrapper = mountAttachments({
      files: [file({ status: 'uploading' })],
      status: 'Een bijlage wordt geüpload...',
    });
    const color = () => wrapper.get('nldd-text:has([role="status"])').attributes('color');
    expect(color()).toBe('secondary');
    await wrapper.setProps({ files: [file({ status: 'error' })], status: 'Uploaden mislukt: a.txt.' });
    expect(color()).toBe('critical');
  });
});
