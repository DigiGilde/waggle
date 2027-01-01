import { mount } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';

import PdfPreviewModal from './PdfPreviewModal.vue';

function mountModal() {
  return mount(PdfPreviewModal, {
    props: {
      fileId: 'f'.repeat(26),
      accountId: 'acc-1',
      filename: 'notulen overleg.pdf',
      onClose: vi.fn(),
    },
  });
}

describe('PdfPreviewModal', () => {
  // Deliberate product choice: the real name rides the URL path so the
  // browser's PDF viewer titles itself with it (see security.md trade-off).
  it('uses the encoded real filename as the viewer path segment', () => {
    const w = mountModal();
    const src = w.find('iframe').attributes('src') ?? '';
    expect(src).toContain('/notulen%20overleg.pdf');
  });

  // Chrome shows a blank page for a PDF in a sandboxed frame.
  it('leaves the frame without a sandbox', () => {
    expect(mountModal().find('iframe').attributes('sandbox')).toBeUndefined();
  });

  it('downloads the file and opens it in a tab of its own', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const w = mountModal();
    const src = w.find('iframe').attributes('src');
    expect(w.find('nldd-button[text="Download"]').attributes('href')).toBe(
      `${src}&disposition=attachment`,
    );
    await w.find('nldd-button[text="Nieuw tabblad"]').trigger('click');
    expect(open).toHaveBeenCalledWith(src, '_blank', 'noopener,noreferrer');
    open.mockRestore();
  });

  // The name rides an attribute on nldd-toolbar-title now, not a text node, so
  // the stub element renders nothing to read.
  it('shows the real filename in the header', () => {
    const w = mountModal();
    expect(w.find('nldd-toolbar-title').attributes('text')).toBe('notulen overleg.pdf');
  });

  it('names the dialog after the file', () => {
    const w = mountModal();
    expect(w.find('nldd-window').attributes('accessible-label')).toContain('notulen overleg.pdf');
  });
});
