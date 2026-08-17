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
