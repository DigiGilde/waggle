import { beforeEach, expect, it, vi } from 'vitest';

const importQuietly = vi.hoisted(() => vi.fn<() => Promise<boolean>>());
vi.mock('../../../lib/staleBundle', () => ({ importQuietly }));

beforeEach(() => {
  vi.resetModules();
  importQuietly.mockReset();
});

it('loads the editor once', async () => {
  importQuietly.mockResolvedValue(true);
  const { loadTextEditor, textEditorLoaded } = await import('./loadTextEditor');
  await Promise.all([loadTextEditor(), loadTextEditor()]);
  await loadTextEditor();
  expect(importQuietly).toHaveBeenCalledTimes(1);
  expect(textEditorLoaded.value).toBe(true);
});

it('tries again after a failure, on the next call and once back online', async () => {
  importQuietly.mockResolvedValueOnce(false).mockResolvedValueOnce(false).mockResolvedValue(true);
  const { loadTextEditor, textEditorFailed, textEditorLoaded } = await import('./loadTextEditor');
  await loadTextEditor();
  await loadTextEditor();
  expect(textEditorLoaded.value).toBe(false);
  expect(textEditorFailed.value).toBe(true);

  window.dispatchEvent(new Event('online'));
  await vi.waitFor(() => expect(textEditorLoaded.value).toBe(true));
  expect(textEditorFailed.value).toBe(false);
});

it('tries again by hand without being quiet about it', async () => {
  vi.doMock('./WaggleTextEditor', () => ({ WaggleTextEditor: class {} }));
  importQuietly.mockResolvedValue(false);
  const { loadTextEditor, retryTextEditor, textEditorFailed, textEditorLoaded } = await import('./loadTextEditor');
  await loadTextEditor();
  await retryTextEditor();
  expect(importQuietly).toHaveBeenCalledTimes(1);
  expect(textEditorLoaded.value).toBe(true);
  expect(textEditorFailed.value).toBe(false);
});
