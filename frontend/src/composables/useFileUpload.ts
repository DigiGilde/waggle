import { onScopeDispose, ref } from 'vue';

import { api } from '../api/client';
import type { OutgoingFile } from '../types/api';
import { uploadOutgoingFile } from '../api/outgoingPosts';

export interface UploadFile {
  localId: string;
  name: string;
  size: number;
  mime: string;
  status: 'pending' | 'uploading' | 'done' | 'error';
  /** Server ref once parked - the currency drafts and scheduled posts travel in. */
  ref?: string;
  error?: string;
  /** The raw File, retained so a failed upload can be retried. Absent for a file
   * seeded from an existing draft: it was parked in a previous session. */
  source?: File;
  /** Object-URL thumbnail for an image just picked. Client-side only (there is no
   * read-back route), so a rehydrated image has none - it falls back to an icon. */
  previewUrl?: string;
}

export interface UseFileUploadResult {
  files: ReturnType<typeof ref<UploadFile[]>>;
  addFile: (f: File) => void;
  seedDone: (parked: OutgoingFile[]) => void;
  removeFile: (localId: string) => void;
  retry: (localId: string) => void;
  clear: () => void;
}

function makeLocalId(): string {
  return `u-${Math.random().toString(36).slice(2, 10)}`;
}

export function useFileUpload() {
  const files = ref<UploadFile[]>([]);

  async function upload(id: string, file: File): Promise<void> {
    files.value = files.value.map((f) =>
      f.localId === id ? { ...f, status: 'uploading' as const } : f,
    );
    try {
      const stored = await uploadOutgoingFile(file);
      // Removed mid-flight: the row is gone from `files`, so the upload we just
      // finished parked bytes that nothing will attach. Free them now instead of
      // waiting on the 7-day sweep (they would otherwise eat the user's quota).
      if (!files.value.some((f) => f.localId === id)) {
        void api.delete(`/api/outgoing-files/${stored.ref}`).catch(() => {});
        return;
      }
      files.value = files.value.map((f) =>
        f.localId === id ? { ...f, status: 'done' as const, ref: stored.ref } : f,
      );
    } catch (err) {
      const detail =
        err && typeof err === 'object' && 'detail' in err
          ? String((err as { detail: unknown }).detail)
          : (err as Error).message;
      files.value = files.value.map((f) =>
        f.localId === id ? { ...f, status: 'error' as const, error: detail } : f,
      );
    }
  }

  function addFile(file: File): void {
    const id = makeLocalId();
    files.value = [
      ...files.value,
      {
        localId: id,
        name: file.name,
        size: file.size,
        mime: file.type || 'application/octet-stream',
        status: 'pending',
        source: file,
        previewUrl: file.type.startsWith('image/') ? URL.createObjectURL(file) : undefined,
      },
    ];
    void upload(id, file);
  }

  function seedDone(parked: OutgoingFile[]): void {
    const known = new Set(files.value.flatMap((f) => (f.ref ? [f.ref] : [])));
    const fresh = parked.filter((p) => !known.has(p.ref));
    if (fresh.length === 0) return;
    files.value = [
      ...files.value,
      ...fresh.map((p) => ({
        localId: makeLocalId(),
        name: p.name,
        size: p.size,
        mime: p.mime,
        status: 'done' as const,
        ref: p.ref,
      })),
    ];
  }

  function removeFile(id: string): void {
    const target = files.value.find((f) => f.localId === id);
    if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl);
    files.value = files.value.filter((f) => f.localId !== id);
    // Free the parked bytes. A ref detached in the composer is attached to no row, so
    // nothing else cleans it up until the 7-day TTL sweep. Best-effort: a failed delete
    // is caught by that sweep anyway.
    if (target?.ref) {
      void api.delete(`/api/outgoing-files/${target.ref}`).catch(() => {});
    }
  }

  function retry(id: string): void {
    const f = files.value.find((x) => x.localId === id);
    if (!f?.source) return;
    void upload(id, f.source);
  }

  // Drop all chips WITHOUT deleting the parked refs: used after scheduling/sending,
  // where the refs are now owned by the created row. Deleting them (removeFile) would
  // pull the file out from under that row.
  function clear(): void {
    for (const f of files.value ?? []) {
      if (f.previewUrl) URL.revokeObjectURL(f.previewUrl);
    }
    files.value = [];
  }

  onScopeDispose(clear);

  return { files, addFile, seedDone, removeFile, retry, clear };
}
