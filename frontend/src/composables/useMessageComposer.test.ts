import { effectScope } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// useFileUpload uploads through these; stub them so addFile never hits the network.
vi.mock('../api/outgoingPosts', () => ({
  uploadOutgoingFile: vi.fn(() => new Promise<never>(() => {})),
}));
vi.mock('../api/client', () => ({ api: { delete: vi.fn(() => Promise.resolve()) } }));

import type { UploadFile } from './useFileUpload';
import { useMessageComposer } from './useMessageComposer';

function file(over: Partial<UploadFile> = {}): UploadFile {
  return { localId: 'l', name: 'a.txt', size: 1, mime: 'text/plain', status: 'done', ...over };
}

function txt(name: string): File {
  return new File(['x'], name, { type: 'text/plain' });
}

describe('useMessageComposer', () => {
  let scope: ReturnType<typeof effectScope>;
  let c: ReturnType<typeof useMessageComposer>;

  beforeEach(() => {
    scope = effectScope();
    scope.run(() => {
      c = useMessageComposer();
    });
  });
  afterEach(() => scope.stop());

  it('doneRefs lists only parked (done) refs', () => {
    c.files.value = [
      file({ localId: '1', status: 'done', ref: 'r1' }),
      file({ localId: '2', status: 'uploading' }),
      file({ localId: '3', status: 'done', ref: 'r3' }),
    ];
    expect(c.doneRefs.value).toEqual(['r1', 'r3']);
  });

  it('uploadingCount counts pending + uploading', () => {
    c.files.value = [
      file({ status: 'pending' }),
      file({ status: 'uploading' }),
      file({ status: 'done', ref: 'r' }),
    ];
    expect(c.uploadingCount.value).toBe(2);
  });

  it('erroredFiles lists errored files', () => {
    c.files.value = [file({ status: 'error', error: 'x' }), file({ status: 'done', ref: 'r' })];
    expect(c.erroredFiles.value).toHaveLength(1);
  });

  it('attachmentStatus reports errors first, with detail', () => {
    c.files.value = [file({ name: 'big.png', status: 'error', error: 'te groot' })];
    expect(c.attachmentStatus.value).toContain('Uploaden mislukt');
    expect(c.attachmentStatus.value).toContain('big.png (te groot)');
  });

  it('attachmentStatus reports uploading (singular vs plural)', () => {
    c.files.value = [file({ status: 'uploading' })];
    expect(c.attachmentStatus.value).toBe('Een bijlage wordt geüpload...');
    c.files.value = [file({ status: 'uploading' }), file({ status: 'pending' })];
    expect(c.attachmentStatus.value).toBe('2 bijlagen worden geüpload...');
  });

  it('attachmentStatus is empty when idle', () => {
    c.files.value = [file({ status: 'done', ref: 'r' })];
    expect(c.attachmentStatus.value).toBe('');
  });

  it('addFilesUpToCap adds files under the cap without error', () => {
    const errs: string[] = [];
    c.addFilesUpToCap([txt('a'), txt('b')], (m) => errs.push(m));
    expect(c.files.value).toHaveLength(2);
    expect(errs).toEqual([]);
  });

  it('addFilesUpToCap fills the remaining slots and reports the overflow', () => {
    c.files.value = Array.from({ length: 9 }, (_, i) => file({ localId: `f${i}` }));
    const errs: string[] = [];
    c.addFilesUpToCap([txt('x'), txt('y'), txt('z')], (m) => errs.push(m));
    expect(c.files.value).toHaveLength(10); // only one slot was left
    expect(errs[0]).toContain('Extra bestanden niet toegevoegd');
  });

  it('addFilesUpToCap reports and adds nothing when already at the cap', () => {
    c.files.value = Array.from({ length: 10 }, (_, i) => file({ localId: `f${i}` }));
    const errs: string[] = [];
    c.addFilesUpToCap([txt('x')], (m) => errs.push(m));
    expect(c.files.value).toHaveLength(10);
    expect(errs).toEqual(['Maximaal 10 bijlagen per bericht.']);
  });
});
