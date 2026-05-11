import { ref } from 'vue';

export interface UploadFile {
  localId: string;
  name: string;
  size: number;
  mime: string;
  status: 'pending' | 'uploading' | 'done' | 'error';
  fileId?: string;
  error?: string;
  /** The raw File, retained so a failed upload can be retried. */
  source: File;
}

export interface UseFileUploadResult {
  files: ReturnType<typeof ref<UploadFile[]>>;
  addFile: (f: File) => void;
  removeFile: (localId: string) => void;
  retry: (localId: string) => void;
}

function makeLocalId(): string {
  return `u-${Math.random().toString(36).slice(2, 10)}`;
}

export function useFileUpload(cardId: string) {
  const files = ref<UploadFile[]>([]);
  const abortControllers = new Map<string, AbortController>();

  async function upload(id: string, file: File): Promise<void> {
    const ctrl = new AbortController();
    abortControllers.set(id, ctrl);
    files.value = files.value.map((f) =>
      f.localId === id ? { ...f, status: 'uploading' as const } : f,
    );
    try {
      const form = new FormData();
      form.append('file', file, file.name);
      const r = await fetch(`/api/cards/${cardId}/files`, {
        method: 'POST',
        body: form,
        signal: ctrl.signal,
        credentials: 'include',
      });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) {
        const detail = (body as { detail?: string })?.detail ?? `upload failed (HTTP ${r.status})`;
        files.value = files.value.map((f) =>
          f.localId === id ? { ...f, status: 'error' as const, error: detail } : f,
        );
        return;
      }
      files.value = files.value.map((f) =>
        f.localId === id
          ? { ...f, status: 'done' as const, fileId: (body as { file_id: string }).file_id }
          : f,
      );
    } catch (err) {
      if ((err as Error).name === 'AbortError') return;
      files.value = files.value.map((f) =>
        f.localId === id ? { ...f, status: 'error' as const, error: (err as Error).message } : f,
      );
    } finally {
      abortControllers.delete(id);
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
      },
    ];
    void upload(id, file);
  }

  function removeFile(id: string): void {
    const ctrl = abortControllers.get(id);
    ctrl?.abort();
    abortControllers.delete(id);
    files.value = files.value.filter((f) => f.localId !== id);
  }

  function retry(id: string): void {
    const f = files.value.find((x) => x.localId === id);
    if (!f) return;
    void upload(id, f.source);
  }

  return { files, addFile, removeFile, retry };
}
